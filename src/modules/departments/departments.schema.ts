import { z } from 'zod';

/** Department / specialty document. */
export interface DepartmentDocument {
  _id: string;
  name: string;
  slug: string;
  tagline: string;
  description: string;
  icon: string;
  conditions: string[];
  createdAt: Date;
  updatedAt: Date;
}

export const createDepartmentSchema = z.object({
  name: z.string().trim().min(2).max(80),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Use lowercase letters, numbers and hyphens'),
  tagline: z.string().trim().min(2).max(120),
  description: z.string().trim().min(10).max(600),
  icon: z.string().trim().min(1).max(40).default('Stethoscope'),
  conditions: z.array(z.string().trim().min(2).max(60)).max(12).default([]),
});

export const updateDepartmentSchema = createDepartmentSchema.partial();

export type CreateDepartmentInput = z.infer<typeof createDepartmentSchema>;
export type UpdateDepartmentInput = z.infer<typeof updateDepartmentSchema>;

/** The six departments required by the assignment brief. */
export const SEED_DEPARTMENTS: Array<
  Pick<DepartmentDocument, 'name' | 'slug' | 'tagline' | 'description' | 'icon' | 'conditions'>
> = [
  {
    name: 'Cardiology',
    slug: 'cardiology',
    tagline: 'Heart & vascular care',
    description:
      'Assessment and management of chest pain, arrhythmia, hypertension and heart failure, with ECG and echocardiography on referral.',
    icon: 'HeartPulse',
    conditions: ['Chest pain', 'High blood pressure', 'Palpitations', 'Heart failure'],
  },
  {
    name: 'Neurology',
    slug: 'neurology',
    tagline: 'Brain & nervous system',
    description:
      'Care for headaches, seizures, stroke recovery, tremor and nerve pain, including long-term management plans.',
    icon: 'Brain',
    conditions: ['Migraine', 'Epilepsy', 'Stroke recovery', 'Neuropathy'],
  },
  {
    name: 'Pediatrics',
    slug: 'pediatrics',
    tagline: 'Infants, children & teens',
    description:
      'Growth monitoring, immunisation schedules, fever and infection care for children from birth to 18 years.',
    icon: 'Baby',
    conditions: ['Fever', 'Vaccination', 'Growth concerns', 'Childhood asthma'],
  },
  {
    name: 'Dermatology',
    slug: 'dermatology',
    tagline: 'Skin, hair & nails',
    description:
      'Diagnosis and treatment of acne, eczema, psoriasis, hair loss and pigmentation disorders.',
    icon: 'Sparkles',
    conditions: ['Acne', 'Eczema', 'Psoriasis', 'Hair loss'],
  },
  {
    name: 'Orthopedics',
    slug: 'orthopedics',
    tagline: 'Bones, joints & mobility',
    description:
      'Management of fractures, sports injuries, joint pain and post-operative rehabilitation.',
    icon: 'Bone',
    conditions: ['Back pain', 'Joint stiffness', 'Sports injury', 'Fracture follow-up'],
  },
  {
    name: 'General Medicine',
    slug: 'general-medicine',
    tagline: 'Everyday adult health',
    description:
      'First-line assessment for fever, fatigue, diabetes, thyroid disorders and routine health screening.',
    icon: 'Stethoscope',
    conditions: ['Fever', 'Diabetes', 'Thyroid', 'Fatigue'],
  },
];