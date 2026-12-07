import { Redis } from "@upstash/redis";
import type {
  Popup,
  Submission,
  PublicPopupConfig,
  PopupFolder,
} from "./types";
import {
  UNCATEGORIZED_FOLDER_ID,
  UNCATEGORIZED_FOLDER_NAME,
  DEFAULT_SUCCESS_TEXT,
  DEFAULT_DISCOUNT_ERROR_TEXT,
} from "./types";
import {
  normalizeButtonStyle,
  normalizeImageSettings,
  normalizeContentStyle,
  normalizeTrigger,
  normalizeSuccessText,
  normFields,
  normalizeDiscountOffer,
  normalizeSmsForm,
} from "./popup-shape";
import {
  getSubmissionDiscount,
  getSubmissionDiscounts,
  type SubmissionDiscountState,
} from "./discount";

let _redis: Redis | null = null;

export function getRedis(): Redis {
  if (_redis) return _redis;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    throw new Error(
      "Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN environment variables",
    );
  }
  _redis = new Redis({ url, token });
  return _redis;
}

// ---- Key helpers ----
export const keys = {
  popup: (id: string) => `popup:${id}`,
  popupsIndex: () => `popups:index`,
  popupSubmissions: (id: string) => `popup:${id}:submissions`,
  submission: (id: string) => `submission:${id}`,
  queuePending: () => `queue:pending`,
  queueFailed: () => `queue:failed`,
  folder: (id: string) => `folder:${id}`,
  foldersIndex: () => `folders:index`,
};

// The Upstash client auto-serializes/deserializes JSON. When a value was
// stored as an object it comes back as an object; guard for string too.
function coerce<T>(value: unknown): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return value as T;
}

// Existing popups in Redis may still have the legacy `fields` boolean map and
// no `template` / `style.textColor`. Normalize any popup read from storage to
// the current shape before it is returned anywhere.
export function migratePopupFields(popup: any): Popup {
  if (!popup || typeof popup !== "object") return popup;

  const style = popup.style || {};
  const migratedStyle = {
    primaryColor: style.primaryColor || "#ffffff",
    buttonColor: style.buttonColor || "#22c55e",
    textColor: style.textColor || "#1a1a1a",
  };

  // normFields handles both the new ordered-array shape and the legacy
  // boolean map, and migrates the old "firstName" key to "name".
  const template = popup.template || "classic";
  // Backwards compatibility: old popups have thankYouUrl but no
  // submissionSuccessText. Only default the success text when neither an
  // explicit success text nor a legacy redirect URL is present, so old popups
  // keep redirecting until they are re-saved in the new builder.
  const hasSuccessText =
    typeof popup.submissionSuccessText === "string" &&
    popup.submissionSuccessText.trim().length > 0;
  const hasLegacyRedirect =
    typeof popup.thankYouUrl === "string" &&
    popup.thankYouUrl.trim().length > 0;
  const submissionSuccessText = hasSuccessText
    ? normalizeSuccessText(popup.submissionSuccessText, DEFAULT_SUCCESS_TEXT)
    : hasLegacyRedirect
      ? ""
      : DEFAULT_SUCCESS_TEXT;

  return {
    ...popup,
    template,
    folderId: popup.folderId || UNCATEGORIZED_FOLDER_ID,
    buttonStyle: normalizeButtonStyle(popup.buttonStyle),
    imageSettings: normalizeImageSettings(popup.imageSettings, template),
    contentStyle: normalizeContentStyle(popup.contentStyle),
    trigger: normalizeTrigger(popup.trigger, popup.id),
    fields: normFields(popup.fields),
    submissionSuccessText,
    trackingScripts:
      typeof popup.trackingScripts === "string" ? popup.trackingScripts : "",
    thankYouUrl:
      typeof popup.thankYouUrl === "string" ? popup.thankYouUrl : "",
    style: migratedStyle,
    // Optional, back-compatible: undefined for popups with no offer.
    discountOffer: normalizeDiscountOffer(popup.discountOffer),
    ...(popup.smsForm !== undefined
      ? { smsForm: normalizeSmsForm(popup.smsForm) }
      : {}),
  } as Popup;
}

export function normalizeFolder(folder: any): PopupFolder | null {
  if (!folder || typeof folder !== "object") return null;
  const id = String(folder.id || "").trim();
  const name = String(folder.name || "").trim();
  if (!id || !name) return null;
  return {
    id,
    name,
    createdAt: String(folder.createdAt || new Date().toISOString()),
    updatedAt: String(
      folder.updatedAt || folder.createdAt || new Date().toISOString(),
    ),
  };
}

export function uncategorizedFolder(): PopupFolder {
  const now = new Date().toISOString();
  return {
    id: UNCATEGORIZED_FOLDER_ID,
    name: UNCATEGORIZED_FOLDER_NAME,
    createdAt: now,
    updatedAt: now,
  };
}

export async function getFolder(id: string): Promise<PopupFolder | null> {
  if (id === UNCATEGORIZED_FOLDER_ID) return uncategorizedFolder();
  const redis = getRedis();
  return normalizeFolder(coerce(await redis.get(keys.folder(id))));
}

export async function getAllFolders(): Promise<PopupFolder[]> {
  const redis = getRedis();
  const ids = (await redis.smembers(keys.foldersIndex())) as string[];
  const folders = await Promise.all((ids || []).map((id) => getFolder(id)));
  const out = folders.filter((f): f is PopupFolder => f !== null);
  out.unshift(uncategorizedFolder());
  return out;
}

export async function saveFolder(folder: PopupFolder): Promise<void> {
  const redis = getRedis();
  await redis.set(keys.folder(folder.id), folder);
  await redis.sadd(keys.foldersIndex(), folder.id);
}

export async function deleteFolderAndMovePopups(
  folderId: string,
): Promise<void> {
  const redis = getRedis();
  const ids = (await redis.smembers(keys.popupsIndex())) as string[];
  const popups = await Promise.all((ids || []).map((id) => getPopup(id)));
  await Promise.all(
    popups
      .filter((p): p is Popup => !!p && p.folderId === folderId)
      .map((p) =>
        savePopup({
          ...p,
          folderId: UNCATEGORIZED_FOLDER_ID,
          updatedAt: new Date().toISOString(),
        }),
      ),
  );
  await redis.del(keys.folder(folderId));
  await redis.srem(keys.foldersIndex(), folderId);
}

// ---- Popup ops ----
export async function savePopup(popup: Popup): Promise<void> {
  const redis = getRedis();
  await redis.set(keys.popup(popup.id), popup);
  await redis.sadd(keys.popupsIndex(), popup.id);
}

export async function getPopup(id: string): Promise<Popup | null> {
  const redis = getRedis();
  const raw = coerce<Popup>(await redis.get(keys.popup(id)));
  return raw ? migratePopupFields(raw) : null;
}

export async function getAllPopupIds(): Promise<string[]> {
  const redis = getRedis();
  const ids = await redis.smembers(keys.popupsIndex());
  return (ids as string[]) ?? [];
}

export async function getAllPopups(): Promise<Popup[]> {
  const ids = await getAllPopupIds();
  const popups = await Promise.all(ids.map((id) => getPopup(id)));
  return popups.filter((p): p is Popup => p !== null);
}

export function toPublicConfig(popup: Popup): PublicPopupConfig {
  return {
    id: popup.id,
    template: popup.template,
    headline: popup.headline,
    subHeadline: popup.subHeadline,
    bodyText: popup.bodyText,
    buttonText: popup.buttonText,
    imageUrl: popup.imageUrl,
    imageSettings: normalizeImageSettings(popup.imageSettings, popup.template),
    contentStyle: normalizeContentStyle(popup.contentStyle),
    fields: popup.fields,
    trigger: popup.trigger,
    submissionSuccessText:
      normalizeSuccessText(popup.submissionSuccessText, "") || "",
    // Raw HTML/JS fired after a successful submission (ad conversion pixels).
    trackingScripts: popup.trackingScripts || "",
    // Legacy redirect target retained only for old popups that set it.
    thankYouUrl: popup.thankYouUrl || "",
    style: popup.style,
    // Only surface a minimal discount hint when an enabled offer exists.
    // Popups without an enabled offer get no new keys at all (rule 2).
    ...(popup.discountOffer?.enabled
      ? {
          discount: {
            enabled: true as const,
            shopUrl: popup.discountOffer.shopUrl,
            errorText:
              popup.discountOffer.errorText || DEFAULT_DISCOUNT_ERROR_TEXT,
            replacesReferrerCode: popup.discountOffer.replacesReferrerCode === true,
            ...(popup.discountOffer.codeNote
              ? { codeNote: popup.discountOffer.codeNote }
              : {}),
          },
        }
      : {}),
    ...(popup.smsForm?.enabled
      ? {
          smsForm: {
            enabled: true as const,
            mode: popup.smsForm.mode,
            switchLabel: popup.smsForm.switchLabel,
            backLabel: popup.smsForm.backLabel,
            phoneLabel: popup.smsForm.phoneLabel,
            consentLabel: popup.smsForm.consentLabel,
          },
        }
      : {}),
  };
}

// ---- Submission ops ----
export async function saveSubmission(sub: Submission): Promise<void> {
  const redis = getRedis();
  await redis.set(keys.submission(sub.id), sub);
  await redis.zadd(keys.popupSubmissions(sub.popupId), {
    score: new Date(sub.submittedAt).getTime(),
    member: sub.id,
  });
}

// Merge discount state (stored in its own key) onto a submission. The claim
// flow never writes submission:{id}, so these fields live separately and are
// overlaid here on read.
function mergeDiscount(
  sub: Submission,
  state: SubmissionDiscountState | null | undefined,
): Submission {
  if (!state) return sub;
  return {
    ...sub,
    ...(state.discount !== undefined ? { discount: state.discount } : {}),
    ...(state.discountStatus !== undefined
      ? { discountStatus: state.discountStatus }
      : {}),
  };
}

// Batch overlay for list readers — one MGET, never a per-item round trip.
// Tolerant: on any failure, returns the submissions unmodified.
async function overlayDiscounts(subs: Submission[]): Promise<Submission[]> {
  if (subs.length === 0) return subs;
  try {
    const states = await getSubmissionDiscounts(subs.map((s) => s.id));
    return subs.map((s) => mergeDiscount(s, states.get(s.id)));
  } catch (err) {
    console.error("[redis] batch discount overlay failed", err);
    return subs;
  }
}

// Raw submission read with no discount overlay.
async function getRawSubmission(id: string): Promise<Submission | null> {
  const redis = getRedis();
  return coerce<Submission>(await redis.get(keys.submission(id)));
}

export async function getSubmission(id: string): Promise<Submission | null> {
  const sub = await getRawSubmission(id);
  if (!sub) return sub;
  // Tolerant overlay: the queue processor also calls getSubmission, so a
  // throwing overlay must never break that path.
  try {
    return mergeDiscount(sub, await getSubmissionDiscount(id));
  } catch (err) {
    console.error("[redis] discount overlay failed for", id, err);
    return sub;
  }
}

export async function getSubmissionIdsForPopup(
  popupId: string,
): Promise<string[]> {
  const redis = getRedis();
  // Newest first.
  const ids = await redis.zrange(keys.popupSubmissions(popupId), 0, -1, {
    rev: true,
  });
  return (ids as string[]) ?? [];
}

export async function getSubmissionsForPopup(
  popupId: string,
): Promise<Submission[]> {
  const ids = await getSubmissionIdsForPopup(popupId);
  const subs = await Promise.all(ids.map((id) => getRawSubmission(id)));
  const present = subs.filter((s): s is Submission => s !== null);
  return overlayDiscounts(present);
}

export async function countSubmissionsForPopup(
  popupId: string,
): Promise<number> {
  const redis = getRedis();
  return (await redis.zcard(keys.popupSubmissions(popupId))) ?? 0;
}

export async function getAllSubmissions(): Promise<Submission[]> {
  const popups = await getAllPopups();
  const lists = await Promise.all(
    popups.map((p) => getSubmissionsForPopup(p.id)),
  );
  const all = lists.flat();
  all.sort(
    (a, b) =>
      new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime(),
  );
  return all;
}

// ---- Queue ops ----
export async function enqueue(submissionId: string): Promise<void> {
  const redis = getRedis();
  await redis.rpush(keys.queuePending(), submissionId);
}

export async function queueDepth(): Promise<number> {
  const redis = getRedis();
  return (await redis.llen(keys.queuePending())) ?? 0;
}

export async function failedCount(): Promise<number> {
  const redis = getRedis();
  return (await redis.scard(keys.queueFailed())) ?? 0;
}
