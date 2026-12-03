const { z } = require('zod');

const checkInSchema = z.object({
  choice: z.enum(['contact', 'activity', 'ignore']),
  contact_id: z.string().trim().min(1).max(64).optional(),
  activity_label: z.string().trim().min(1).max(120).optional()
}).strict();

const contactSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  name: z.string().trim().min(1).max(120),
  relationship: z.string().trim().max(80).optional().nullable(),
  email: z.string().trim().email().max(255),
  phone: z.string().trim().max(32).optional().nullable(),
  // The contact may be emailed if a red zone escalates
  ok_to_notify: z.boolean().default(false)
}).strict();

const registrationContactSchema = z.object({
  name: z.string().trim().min(1).max(100),
  relationship: z.string().trim().max(50).optional().nullable(),
  phone: z.string().trim().max(30).optional().nullable(),
  email: z.string().trim().email().max(255).optional().nullable()
}).strict();

const supportPlanSchema = z.object({
  // The trusted contact added at registration (edit / add the email used for red-zone escalation)
  registration_contact: registrationContactSchema.optional(),
  contacts: z.array(contactSchema).max(5).default([]),
  coping_activities: z.array(z.string().trim().min(1).max(120)).max(15).default([])
}).strict();

module.exports = { checkInSchema, supportPlanSchema };
