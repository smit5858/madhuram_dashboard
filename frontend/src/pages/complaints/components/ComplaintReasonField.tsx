import { lazy, Suspense, useCallback } from "react";
import { useFormikContext } from "formik";
import toast from "react-hot-toast";
import complaintService from "@/services/complaint.service";
import { toAbsoluteApiUrl } from "@/services/http-service";
import { prepareProductImage } from "@/pages/products/utils/productImage";
import type { ComplaintEntryFormValues } from "@/validation/complaint.validation";

// Quill is only downloaded when the complaint form is opened.
const RichTextEditor = lazy(() => import("@/shared/components/richText/RichTextEditor"));

type ApiError = { response?: { data?: { message?: string } }; message?: string };

interface ComplaintReasonFieldProps {
  error?: string;
}

/** Rich text "Reason / details" for the complaint form (same editor as product descriptions). Images
 *  are resized and uploaded straight away; the reason itself is saved with the form. Writes
 *  `reasonHtml` (saved) and `reason` (plain text, validated for length by complaintEntrySchema). */
const ComplaintReasonField = ({ error }: ComplaintReasonFieldProps) => {
  const { values, setFieldValue, setFieldTouched } = useFormikContext<ComplaintEntryFormValues>();
  // Read once: the editor is uncontrolled after mount (the form modal remounts per complaint).
  const initialHtml = values.reasonHtml;

  const handleChange = useCallback(
    (html: string, text: string) => {
      void setFieldValue("reasonHtml", html, false);
      void setFieldValue("reason", text);
      void setFieldTouched("reason", true, false);
    },
    [setFieldValue, setFieldTouched]
  );

  const handleImageUpload = useCallback(async (file: File) => {
    const blob = await prepareProductImage(file);
    const { data } = await complaintService.uploadReasonImage(blob);
    return toAbsoluteApiUrl(data.data.path);
  }, []);

  const handleImageError = useCallback((err: unknown) => {
    toast.error((err as ApiError).response?.data?.message || (err as ApiError).message || "Image upload failed");
  }, []);

  return (
    <div className="cmp-reason">
      <p className="form-input-label">Reason / details</p>
      <Suspense fallback={<div className="h-44 animate-pulse rounded-lg border border-slate-200 bg-slate-50" />}>
        <RichTextEditor
          value={initialHtml}
          onChange={handleChange}
          onImageUpload={handleImageUpload}
          onImageUploadError={handleImageError}
          placeholder="e.g. Customer needs ThinkDiag software installed on new laptop — paste or drop screenshots here"
          minHeight={120}
        />
      </Suspense>
      {error && <div className="formik-input-error">{error}</div>}
    </div>
  );
};

export default ComplaintReasonField;
