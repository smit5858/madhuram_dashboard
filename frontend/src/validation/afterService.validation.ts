import { z } from "zod";
import { AFTER_SERVICE_DESCRIPTION_MAX, AFTER_SERVICE_TITLE_MAX } from "@/shared/constants/afterServiceFiles";

export const afterServiceEntrySchema = z.object({
  title: z
    .string()
    .trim()
    .min(1, "Title is required")
    .max(AFTER_SERVICE_TITLE_MAX, `Title must be under ${AFTER_SERVICE_TITLE_MAX} characters`),
  description: z.string().max(AFTER_SERVICE_DESCRIPTION_MAX, `Message must be under ${AFTER_SERVICE_DESCRIPTION_MAX} characters`).optional(),
});

export type AfterServiceEntryFormValues = z.infer<typeof afterServiceEntrySchema> & { description: string };
