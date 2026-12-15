import { z } from 'zod'

export const runAnswersSchema = z.object({
  answers: z
    .record(
      z.string().max(10),
      z
        .string()
        .trim()
        .transform(s => s.slice(0, 500))
    )
    .refine(a => Object.keys(a).length <= 10, 'Demasiadas respuestas'),
})
