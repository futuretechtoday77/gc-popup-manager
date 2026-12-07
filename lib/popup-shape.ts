import type {
  Popup,
  PopupField,
  PopupStyle,
  PopupImageSettings,
  PopupContentStyle,
  ContentBlockStyle,
  ContentAlign,
  PopupButtonStyle,
  PopupTemplate,
  PopupTrigger,
  FieldKey,
  DiscountOffer,
  DiscountTier,
  SmsFormSettings,
} from "./types";
import {
  DEFAULT_FIELDS,
  DEFAULT_SUCCESS_TEXT,
  UNCATEGORIZED_FOLDER_ID,
  DEFAULT_DISCOUNT_ERROR_TEXT,
  DEFAULT_SMS_CONSENT,
} from "./types";
import { sanitize, slugify } from "./validate";
import { nowIso } from "./id";

const FIELD_KEYS: FieldKey[] = ["name", "phone", "notes"];
const TEMPLATES: PopupTemplate[] = ["classic", "minimal", "slideup", "split"];

// Map any legacy field key to the current one. The user-facing "firstName"
// field was renamed to "name"; accept both from stored/legacy input.
function canonicalFieldKey(raw: unknown): FieldKey | null {
  const k = sanitize(raw, 32);
  if (k === "firstName") return "name";
  return (FIELD_KEYS as string[]).includes(k) ? (k as FieldKey) : null;
}

const MAX_DELAY_SECONDS = 86400;
export function normalizeTrigger(v: unknown, popupId: string): PopupTrigger {
  const t = (v || {}) as Record<string, unknown>;
  const type =
    t.type === "delay" || t.type === "exitIntent" ? t.type : "button";
  const n = Number(t.delaySeconds);
  return {
    type,
    delaySeconds: Number.isFinite(n)
      ? Math.max(1, Math.min(MAX_DELAY_SECONDS, Math.round(n)))
      : 30,
    buttonSelector:
      sanitize(t.buttonSelector, 500) || `[data-gc-popup-trigger="${popupId}"]`,
    showOncePerSession: boolField(t.showOncePerSession, true),
  };
}

function boolField(v: unknown, def = false): boolean {
  if (typeof v === "boolean") return v;
  if (v === "true" || v === 1 || v === "1") return true;
  if (v === "false" || v === 0 || v === "0") return false;
  return def;
}

function defaultFor(key: FieldKey): PopupField {
  const d = DEFAULT_FIELDS.find((f) => f.key === key);
  // DEFAULT_FIELDS always contains all three keys.
  return d
    ? { ...d }
    : {
        key,
        enabled: false,
        label: key,
        placeholder: "",
        required: false,
        order: 0,
      };
}

// Accept the new ordered array shape, the legacy boolean map, and legacy
// firstName keys. Always return a normalized, fully-populated ordered array of
// all known field keys.
export function normFields(v: unknown): PopupField[] {
  // Legacy boolean map { firstName|name, phone, notes }.
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const map = v as Record<string, unknown>;
    const looksLegacy =
      typeof map.firstName === "boolean" ||
      typeof map.name === "boolean" ||
      typeof map.phone === "boolean" ||
      typeof map.notes === "boolean";
    if (looksLegacy) {
      const legacyLookup: Record<FieldKey, unknown> = {
        name: map.name !== undefined ? map.name : map.firstName,
        phone: map.phone,
        notes: map.notes,
      };
      return FIELD_KEYS.map((key, i) => {
        const base = defaultFor(key);
        return {
          ...base,
          enabled: boolField(legacyLookup[key], base.enabled),
          order: i,
        };
      });
    }
  }

  const arr = Array.isArray(v) ? v : [];
  const byKey = new Map<FieldKey, PopupField>();
  for (const raw of arr) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const key = canonicalFieldKey(r.key);
    if (!key) continue;
    const base = defaultFor(key);
    const orderNum = Number(r.order);
    byKey.set(key, {
      key,
      enabled: boolField(r.enabled, base.enabled),
      label: sanitize(r.label, 100) || base.label,
      placeholder: sanitize(r.placeholder, 200) || base.placeholder,
      required: boolField(r.required, base.required),
      order: Number.isFinite(orderNum) ? orderNum : base.order,
    });
  }

  // Ensure every known key exists (fill any that were missing from input).
  for (const key of FIELD_KEYS) {
    if (!byKey.has(key)) byKey.set(key, defaultFor(key));
  }

  const out = Array.from(byKey.values());
  // Sort by declared order, then re-normalize order to 0-based contiguous.
  out.sort((a, b) => a.order - b.order);
  out.forEach((f, i) => (f.order = i));
  return out;
}

function normTemplate(v: unknown): PopupTemplate {
  const s = sanitize(v, 16) as PopupTemplate;
  return TEMPLATES.includes(s) ? s : "classic";
}

export function defaultImageSettings(
  template: PopupTemplate = "classic",
): PopupImageSettings {
  return {
    fit: "cover",
    position: "center center",
    scale: 100,
    desktopHeight: template === "split" ? 360 : 180,
    mobileHeight: 150,
  };
}

export function normalizeImageSettings(
  v: unknown,
  template: PopupTemplate = "classic",
): PopupImageSettings {
  const raw = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const defaults = defaultImageSettings(template);
  const fit =
    raw.fit === "contain" || raw.fit === "fill" || raw.fit === "cover"
      ? raw.fit
      : defaults.fit;
  const positionRaw = sanitize(raw.position, 40).toLowerCase().trim();
  const validPosition =
    /^(left|center|right)(?: (top|center|bottom))?$|^(top|center|bottom)(?: (left|center|right))?$/.test(
      positionRaw,
    );
  const clamp = (
    value: unknown,
    min: number,
    max: number,
    fallback: number,
  ) => {
    const n = Number(value);
    return Number.isFinite(n)
      ? Math.max(min, Math.min(max, Math.round(n)))
      : fallback;
  };
  return {
    fit,
    position: validPosition ? positionRaw : defaults.position,
    scale: clamp(raw.scale, 50, 150, defaults.scale),
    desktopHeight: clamp(raw.desktopHeight, 100, 360, defaults.desktopHeight),
    mobileHeight: clamp(raw.mobileHeight, 100, 260, defaults.mobileHeight),
  };
}

// ---- Content typography ----

// Only safe, self-hosting-free web fonts are allowed. Keys map to CSS stacks
// in the renderer; here we just validate the key.
export const SAFE_FONT_FAMILIES = [
  "system",
  "arial",
  "georgia",
  "verdana",
  "sans-serif",
] as const;
export type SafeFontFamily = (typeof SAFE_FONT_FAMILIES)[number];

export function defaultContentStyle(): PopupContentStyle {
  return {
    headline: { align: "center", fontSize: 22, fontWeight: 700 },
    subHeadline: { align: "left", fontSize: 14, fontWeight: 400 },
    bodyText: { align: "left", fontSize: 13, fontWeight: 400 },
    fontFamily: "system",
  };
}

function normAlign(v: unknown, fallback: ContentAlign): ContentAlign {
  return v === "left" || v === "center" || v === "right" ? v : fallback;
}

function normBlock(
  v: unknown,
  defaults: ContentBlockStyle,
): ContentBlockStyle {
  const raw = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const clamp = (value: unknown, min: number, max: number, fb: number) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fb;
  };
  return {
    align: normAlign(raw.align, defaults.align),
    // Desktop-authorable range; the renderer clamps further on mobile.
    fontSize: clamp(raw.fontSize, 10, 48, defaults.fontSize),
    fontWeight: clamp(raw.fontWeight, 300, 900, defaults.fontWeight),
  };
}

export function normalizeContentStyle(v: unknown): PopupContentStyle {
  const raw = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const defaults = defaultContentStyle();
  const family = sanitize(raw.fontFamily, 32).toLowerCase();
  return {
    headline: normBlock(raw.headline, defaults.headline),
    subHeadline: normBlock(raw.subHeadline, defaults.subHeadline),
    bodyText: normBlock(raw.bodyText, defaults.bodyText),
    fontFamily: (SAFE_FONT_FAMILIES as readonly string[]).includes(family)
      ? family
      : defaults.fontFamily,
  };
}

export function defaultButtonStyle(): PopupButtonStyle {
  return {
    label: "Get started",
    backgroundColor: "#22c55e",
    textColor: "#ffffff",
    hoverBackgroundColor: "#16a34a",
    borderColor: "#22c55e",
    borderWidth: 0,
    borderRadius: 8,
    fontSize: 16,
    fontWeight: 600,
    paddingX: 20,
    paddingY: 12,
    shadow: "0 4px 12px rgba(0,0,0,.12)",
    width: "auto",
    alignment: "center",
  };
}

export function normalizeButtonStyle(v: unknown): PopupButtonStyle {
  const raw = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const defaults = defaultButtonStyle();
  const clamp = (
    value: unknown,
    min: number,
    max: number,
    fallback: number,
  ) => {
    const n = Number(value);
    return Number.isFinite(n)
      ? Math.max(min, Math.min(max, Math.round(n)))
      : fallback;
  };
  const color = (value: unknown, fallback: string) =>
    sanitize(value, 80) || fallback;
  return {
    label: sanitize(raw.label, 100) || defaults.label,
    backgroundColor: color(raw.backgroundColor, defaults.backgroundColor),
    textColor: color(raw.textColor, defaults.textColor),
    hoverBackgroundColor: color(
      raw.hoverBackgroundColor,
      defaults.hoverBackgroundColor,
    ),
    borderColor: color(raw.borderColor, defaults.borderColor),
    borderWidth: clamp(raw.borderWidth, 0, 8, defaults.borderWidth),
    borderRadius: clamp(raw.borderRadius, 0, 40, defaults.borderRadius),
    fontSize: clamp(raw.fontSize, 10, 32, defaults.fontSize),
    fontWeight: clamp(raw.fontWeight, 400, 900, defaults.fontWeight),
    paddingX: clamp(raw.paddingX, 0, 60, defaults.paddingX),
    paddingY: clamp(raw.paddingY, 0, 40, defaults.paddingY),
    shadow: sanitize(raw.shadow, 160) || defaults.shadow,
    width: raw.width === "full" ? "full" : "auto",
    alignment:
      raw.alignment === "left" || raw.alignment === "right"
        ? raw.alignment
        : "center",
  };
}

function normStyle(v: unknown): PopupStyle {
  const s = (v || {}) as Record<string, unknown>;
  return {
    primaryColor: sanitize(s.primaryColor, 32) || "#ffffff",
    buttonColor: sanitize(s.buttonColor, 32) || "#22c55e",
    textColor: sanitize(s.textColor, 32) || "#1a1a1a",
  };
}

function normStatus(v: unknown): Popup["status"] {
  const s = sanitize(v, 16);
  if (s === "active" || s === "inactive" || s === "draft") return s;
  return "draft";
}

// Allow simple multi-line success text. Keep newlines, strip other control
// characters, and cap length. The renderer escapes and converts \n to <br>.
export function normalizeSuccessText(v: unknown, fallback: string): string {
  if (v === undefined || v === null) return fallback;
  const str = String(v)
    // eslint-disable-next-line no-control-regex
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .slice(0, 500)
    .trim();
  return str;
}

function normDomains(v: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(v)) list = v;
  else if (typeof v === "string") list = v.split(/[\n,]/);
  return list
    .map((d) => sanitize(d, 253).toLowerCase())
    .filter((d) => d.length > 0);
}

// ---- Discount offer ----

const PRODUCT_GID_RE = /^gid:\/\/shopify\/Product\/[^/]+$/;
const VARIANT_GID_RE = /^gid:\/\/shopify\/ProductVariant\/[^/]+$/;
const COLLECTION_GID_RE = /^gid:\/\/shopify\/Collection\/[^/]+$/;
// Prefix as authored by the admin, e.g. "LM-" (the trailing dash is optional).
const CODE_PREFIX_RE = /^[A-Z0-9]{1,8}-?$/;

function toStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    const s = sanitize(item, 200);
    if (s) out.push(s);
  }
  return out;
}

type DiscountValidation =
  | { ok: true; value: DiscountOffer }
  | { ok: false; error: string };

// Strictly validate a discount offer from request input. Returns a normalized,
// canonical DiscountOffer on success, or a clear error message to surface as a
// 400 on save. Used by the admin + v1 popup create/update endpoints.
export function validateDiscountOffer(raw: unknown): DiscountValidation {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "discountOffer must be an object" };
  }
  const o = raw as Record<string, unknown>;

  if (o.type !== "percent" && o.type !== "fixed") {
    return {
      ok: false,
      error: 'discountOffer.type must be "percent" or "fixed"',
    };
  }
  const type = o.type;

  const value = Number(o.value);
  if (!Number.isFinite(value)) {
    return { ok: false, error: "discountOffer.value must be a number" };
  }
  if (type === "percent") {
    if (!(value >= 1 && value <= 90)) {
      return {
        ok: false,
        error: "discountOffer.value (percent) must be between 1 and 90",
      };
    }
  } else if (!(value > 0)) {
    return {
      ok: false,
      error: "discountOffer.value (fixed) must be greater than 0",
    };
  }

  if (
    o.appliesTo !== "all" &&
    o.appliesTo !== "products" &&
    o.appliesTo !== "collections"
  ) {
    return {
      ok: false,
      error: 'discountOffer.appliesTo must be "all", "products" or "collections"',
    };
  }
  const appliesTo = o.appliesTo;

  const productIds = toStringArray(o.productIds);
  const collectionIds = toStringArray(o.collectionIds);
  for (const gid of productIds) {
    if (!PRODUCT_GID_RE.test(gid) && !VARIANT_GID_RE.test(gid)) {
      return {
        ok: false,
        error: `discountOffer.productIds contains an invalid Product/ProductVariant GID: ${gid}`,
      };
    }
  }
  for (const gid of collectionIds) {
    if (!COLLECTION_GID_RE.test(gid)) {
      return {
        ok: false,
        error: `discountOffer.collectionIds contains an invalid Collection GID: ${gid}`,
      };
    }
  }
  // Optional tiers: one code per tier, each with its own value and products.
  let tiers: DiscountTier[] | undefined;
  if (Array.isArray(o.tiers) && o.tiers.length > 0) {
    if (appliesTo !== "products") {
      return { ok: false, error: 'discountOffer.tiers require appliesTo "products"' };
    }
    if (o.tiers.length > 5) {
      return { ok: false, error: "discountOffer.tiers allows at most 5 tiers" };
    }
    tiers = [];
    for (let i = 0; i < o.tiers.length; i++) {
      const t = (o.tiers[i] || {}) as Record<string, unknown>;
      const tv = Number(t.value);
      const okValue = type === "percent" ? tv >= 1 && tv <= 90 : tv > 0;
      if (!Number.isFinite(tv) || !okValue) {
        return { ok: false, error: `discountOffer.tiers[${i}].value is out of range` };
      }
      const tp = toStringArray(t.productIds);
      if (tp.length === 0) {
        return { ok: false, error: `discountOffer.tiers[${i}].productIds is required` };
      }
      for (const gid of tp) {
        if (!PRODUCT_GID_RE.test(gid) && !VARIANT_GID_RE.test(gid)) {
          return { ok: false, error: `discountOffer.tiers[${i}].productIds contains an invalid GID: ${gid}` };
        }
      }
      tiers.push({ label: sanitize(t.label, 60) || `Tier ${i + 1}`, value: tv, productIds: tp });
    }
    // Keep the flat fields meaningful for older readers: union of products,
    // the largest value.
    productIds.splice(0, productIds.length, ...Array.from(new Set(tiers.flatMap((t) => t.productIds))));
  }

  if (appliesTo === "products" && productIds.length === 0) {
    return {
      ok: false,
      error: 'discountOffer.productIds is required when appliesTo is "products"',
    };
  }
  if (appliesTo === "collections" && collectionIds.length === 0) {
    return {
      ok: false,
      error:
        'discountOffer.collectionIds is required when appliesTo is "collections"',
    };
  }

  const expiryDaysRaw = o.expiryDays === undefined ? 7 : Number(o.expiryDays);
  if (
    !Number.isInteger(expiryDaysRaw) ||
    expiryDaysRaw < 1 ||
    expiryDaysRaw > 60
  ) {
    return {
      ok: false,
      error: "discountOffer.expiryDays must be an integer between 1 and 60",
    };
  }

  const codePrefix = sanitize(o.codePrefix, 16).toUpperCase();
  if (!CODE_PREFIX_RE.test(codePrefix)) {
    return {
      ok: false,
      error:
        "discountOffer.codePrefix must be 1-8 uppercase letters/digits with an optional trailing dash (e.g. LM-)",
    };
  }

  let minSubtotal: number | null = null;
  if (o.minSubtotal !== null && o.minSubtotal !== undefined && o.minSubtotal !== "") {
    const m = Number(o.minSubtotal);
    if (!Number.isFinite(m) || m < 0) {
      return {
        ok: false,
        error: "discountOffer.minSubtotal must be a non-negative number or null",
      };
    }
    minSubtotal = m;
  }

  const dailyCapRaw = o.dailyCap === undefined ? 200 : Number(o.dailyCap);
  if (!Number.isInteger(dailyCapRaw) || dailyCapRaw < 0) {
    return {
      ok: false,
      error: "discountOffer.dailyCap must be a non-negative integer (0 pauses the offer)",
    };
  }

  const shopUrl = sanitize(o.shopUrl, 2000);
  if (!shopUrl || !/^https?:\/\//i.test(shopUrl)) {
    return {
      ok: false,
      error: "discountOffer.shopUrl must be an absolute http(s) URL",
    };
  }

  const errorText =
    sanitize(o.errorText, 300) || DEFAULT_DISCOUNT_ERROR_TEXT;

  return {
    ok: true,
    value: {
      enabled: boolField(o.enabled, false),
      type,
      value,
      appliesTo,
      productIds,
      collectionIds,
      appliesOnEachItem: boolField(o.appliesOnEachItem, false),
      minSubtotal,
      expiryDays: expiryDaysRaw,
      codePrefix,
      combinesWithProduct: boolField(o.combinesWithProduct, true),
      replacesReferrerCode: boolField(o.replacesReferrerCode, false),
      eligibility: o.eligibility === "anyone" ? "anyone" : "first-order",
      dailyCap: dailyCapRaw,
      shopUrl,
      errorText,
      ...(tiers ? { tiers } : {}),
      ...(sanitize(o.codeNote, 300) ? { codeNote: sanitize(o.codeNote, 300) } : {}),
    },
  };
}

// Lenient normalization used on read/migration and when building a popup from
// already-validated input. Returns undefined when there is no offer or it is
// not recoverable (strict validation at save time is the real gatekeeper).
export function normalizeDiscountOffer(raw: unknown): DiscountOffer | undefined {
  if (raw === null || raw === undefined) return undefined;
  const res = validateDiscountOffer(raw);
  return res.ok ? res.value : undefined;
}

// Strict validation for the optional switchable SMS form. Labels are display
// strings only; email stays required in both forms by design.
export function validateSmsForm(
  raw: unknown,
): { ok: true; value: SmsFormSettings } | { ok: false; error: string } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const mode = o.mode === "sms-first" ? "sms-first" : "email-first";
  return {
    ok: true,
    value: {
      enabled: boolField(o.enabled, false),
      mode,
      switchLabel: sanitize(o.switchLabel, 60) || "Prefer SMS?",
      backLabel: sanitize(o.backLabel, 60) || "Prefer email?",
      phoneLabel: sanitize(o.phoneLabel, 60) || "Mobile number",
      consentLabel: sanitize(o.consentLabel, 200) || DEFAULT_SMS_CONSENT,
    },
  };
}

// Lenient normalization used on read/migration.
export function normalizeSmsForm(raw: unknown): SmsFormSettings | undefined {
  if (raw === null || raw === undefined) return undefined;
  const res = validateSmsForm(raw);
  return res.ok ? res.value : undefined;
}

// Build a brand new popup from request input.
export function buildNewPopup(input: Record<string, unknown>): Popup {
  const now = nowIso();
  const name = sanitize(input.name, 200) || "Untitled Popup";
  const rawId = sanitize(input.id, 64);
  const id = slugify(rawId || name) || `popup-${Date.now()}`;
  return {
    id,
    name,
    site: sanitize(input.site, 120),
    status: normStatus(input.status),
    template: normTemplate(input.template),
    headline: sanitize(input.headline, 300),
    subHeadline: sanitize(input.subHeadline, 300),
    bodyText: sanitize(input.bodyText, 2000),
    buttonText: sanitize(input.buttonText, 100) || "Submit",
    imageUrl: sanitize(input.imageUrl, 2000),
    imageSettings: normalizeImageSettings(
      input.imageSettings,
      normTemplate(input.template),
    ),
    contentStyle: normalizeContentStyle(input.contentStyle),
    folderId: sanitize(input.folderId, 100) || UNCATEGORIZED_FOLDER_ID,
    buttonStyle: normalizeButtonStyle(input.buttonStyle),
    fields: normFields(input.fields),
    trigger: normalizeTrigger(input.trigger, id),
    gcTagId: sanitize(input.gcTagId, 200),
    submissionSuccessText: normalizeSuccessText(
      input.submissionSuccessText,
      DEFAULT_SUCCESS_TEXT,
    ),
    trackingScripts: sanitize(input.trackingScripts, 20000),
    thankYouUrl: sanitize(input.thankYouUrl, 2000),
    allowedDomains: normDomains(input.allowedDomains),
    style: normStyle(input.style),
    discountOffer: normalizeDiscountOffer(input.discountOffer),
    ...(input.smsForm !== undefined
      ? { smsForm: normalizeSmsForm(input.smsForm) }
      : {}),
    createdAt: now,
    updatedAt: now,
  };
}

// Apply updates onto an existing popup. The id and createdAt are immutable.
export function applyPopupUpdate(
  existing: Popup,
  input: Record<string, unknown>,
): Popup {
  const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k);
  return {
    ...existing,
    name: has("name")
      ? sanitize(input.name, 200) || existing.name
      : existing.name,
    site: has("site") ? sanitize(input.site, 120) : existing.site,
    status: has("status") ? normStatus(input.status) : existing.status,
    template: has("template")
      ? normTemplate(input.template)
      : existing.template,
    headline: has("headline")
      ? sanitize(input.headline, 300)
      : existing.headline,
    subHeadline: has("subHeadline")
      ? sanitize(input.subHeadline, 300)
      : existing.subHeadline,
    bodyText: has("bodyText")
      ? sanitize(input.bodyText, 2000)
      : existing.bodyText,
    buttonText: has("buttonText")
      ? sanitize(input.buttonText, 100) || existing.buttonText
      : existing.buttonText,
    imageUrl: has("imageUrl")
      ? sanitize(input.imageUrl, 2000)
      : existing.imageUrl,
    folderId: has("folderId")
      ? sanitize(input.folderId, 100) || UNCATEGORIZED_FOLDER_ID
      : existing.folderId || UNCATEGORIZED_FOLDER_ID,
    buttonStyle: has("buttonStyle")
      ? normalizeButtonStyle(input.buttonStyle)
      : normalizeButtonStyle(existing.buttonStyle),
    imageSettings: has("imageSettings")
      ? normalizeImageSettings(
          input.imageSettings,
          has("template") ? normTemplate(input.template) : existing.template,
        )
      : normalizeImageSettings(
          existing.imageSettings,
          has("template") ? normTemplate(input.template) : existing.template,
        ),
    contentStyle: has("contentStyle")
      ? normalizeContentStyle(input.contentStyle)
      : normalizeContentStyle(existing.contentStyle),
    fields: has("fields") ? normFields(input.fields) : existing.fields,
    trigger: has("trigger")
      ? normalizeTrigger(input.trigger, existing.id)
      : normalizeTrigger(existing.trigger, existing.id),
    gcTagId: has("gcTagId") ? sanitize(input.gcTagId, 200) : existing.gcTagId,
    submissionSuccessText: has("submissionSuccessText")
      ? normalizeSuccessText(
          input.submissionSuccessText,
          existing.submissionSuccessText || DEFAULT_SUCCESS_TEXT,
        )
      : normalizeSuccessText(
          existing.submissionSuccessText,
          DEFAULT_SUCCESS_TEXT,
        ),
    thankYouUrl: has("thankYouUrl")
      ? sanitize(input.thankYouUrl, 2000)
      : existing.thankYouUrl,
    trackingScripts: has("trackingScripts")
      ? sanitize(input.trackingScripts, 20000)
      : existing.trackingScripts,
    allowedDomains: has("allowedDomains")
      ? normDomains(input.allowedDomains)
      : existing.allowedDomains,
    style: has("style") ? normStyle(input.style) : existing.style,
    // Setting discountOffer to null/undefined clears it; an object replaces it.
    discountOffer: has("discountOffer")
      ? normalizeDiscountOffer(input.discountOffer)
      : existing.discountOffer,
    ...(has("smsForm")
      ? { smsForm: normalizeSmsForm(input.smsForm) }
      : {}),
    updatedAt: nowIso(),
  };
}
