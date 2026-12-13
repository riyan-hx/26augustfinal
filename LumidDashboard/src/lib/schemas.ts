// One schema per input, shared by forms (client) and Edge Functions (server).
import { z } from "zod";

const trimmed = (max: number) => z.string().trim().max(max);

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/, "Use 3–40 lowercase letters, numbers or hyphens.")
  .refine(
    (s) => !["www", "app", "api", "admin", "book", "mail", "help", "support", "status", "lumid", "login"].includes(s),
    "This name is reserved.",
  );

export const emailSchema = z.string().trim().toLowerCase().email("Enter a valid email.").max(254);

export const phoneSchema = z
  .string()
  .trim()
  .regex(/^\+?[0-9 ()-]{7,20}$/, "Enter a valid phone number.");

/**
 * WhatsApp number in international format (+919876543210). A 10-digit Indian
 * mobile (with or without a leading 0 or 91) is read as +91. Mirrors
 * private.normalize_phone() in the database.
 */
export function toE164(raw: string): string | null {
  const plus = raw.replace(/[^0-9+]/g, '')
  if (/^\+[1-9][0-9]{7,14}$/.test(plus)) return plus
  const digits = raw.replace(/\D/g, '')
  if (/^0?[6-9][0-9]{9}$/.test(digits)) return `+91${digits.slice(-10)}`
  if (/^91[6-9][0-9]{9}$/.test(digits)) return `+${digits}`
  return null
}

export const whatsappSchema = z
  .string()
  .trim()
  .min(1, 'Enter your WhatsApp number.')
  .transform((value, ctx) => {
    const e164 = toE164(value)
    if (!e164) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Enter a valid WhatsApp number, e.g. 98765 43210 or +44 7700 900123.' })
      return z.NEVER
    }
    return e164
  })

export const notificationSettingsSchema = z.object({
  whatsapp_number: whatsappSchema,
  notify_whatsapp: z.boolean(),
  meeting_link: z
    .string()
    .trim()
    .max(300)
    .refine((v) => v === '' || /^https:\/\/\S+$/.test(v), 'Paste a link that starts with https://')
    .transform((v) => v || null),
})

export const profileSchema = z.object({
  display_name: trimmed(120).min(2, "Enter your name."),
  title: trimmed(80).default("Psychologist"),
  bio: trimmed(2000).default(""),
  city: trimmed(80).default(""),
  languages: z.array(trimmed(40).min(1)).max(10).default([]),
  specialties: z.array(trimmed(60).min(1)).max(12).default([]),
  years_experience: z.number().int().min(0).max(70).nullable().default(null),
  rci_number: trimmed(40).nullable().default(null),
  slug: slugSchema.optional(),
  // `preset:<id>` or a storage path `<folder>/<file>`; null shows initials.
  photo_path: z.string().regex(/^(preset:[a-z0-9-]{2,24}|[\w-]{1,64}\/[\w.-]{1,80})$/, "That photo couldn’t be used.").nullable().optional(),
});

export const sessionTypeSchema = z.object({
  name: trimmed(80).min(1, "Name the session."),
  description: trimmed(300).default(""),
  duration_minutes: z.number().int().min(15).max(240),
  price_paise: z.number().int().min(0).max(10_000_000),
  buffer_minutes: z.number().int().min(0).max(120).default(10),
  is_active: z.boolean().default(true),
});

const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM.");

export const availabilityRuleSchema = z
  .object({ weekday: z.number().int().min(0).max(6), start_time: timeOfDay, end_time: timeOfDay })
  .refine((r) => r.end_time > r.start_time, { message: "End must be after start.", path: ["end_time"] });

export const bookingRequestSchema = z.object({
  slug: slugSchema,
  session_type_id: z.string().uuid(),
  starts_at: z.string().datetime({ offset: true }),
  full_name: trimmed(120).min(2, "Enter your name."),
  email: emailSchema,
  // Booking confirmations, the Meet link and reminders go to this number.
  phone: whatsappSchema,
  note: trimmed(1000).optional(),
  accept_terms: z.literal(true, { errorMap: () => ({ message: "Please accept the terms to book." }) }),
});

export const cancelSchema = z.object({ reason: trimmed(500).min(3, "Add a short reason for the patient.") });

export const followUpSchema = z.object({
  patient_id: z.string().uuid(),
  booking_id: z.string().uuid().nullable().default(null),
  due_at: z.string().datetime({ offset: true }),
  message: trimmed(1000).min(1, "Write a message."),
  channel: z.enum(["email", "whatsapp"]).default("email"),
});

export type ProfileInput = z.input<typeof profileSchema>;
export type SessionTypeInput = z.infer<typeof sessionTypeSchema>;
export type AvailabilityRuleInput = z.infer<typeof availabilityRuleSchema>;
export type BookingRequest = z.infer<typeof bookingRequestSchema>;
export type FollowUpInput = z.infer<typeof followUpSchema>;
export type NotificationSettingsInput = z.input<typeof notificationSettingsSchema>;

/** Flattens zod issues into { field: message } for the error contract. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join(".") || "_";
    out[key] ??= issue.message;
  }
  return out;
}
