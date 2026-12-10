import { lazy, Suspense, useCallback } from "react";
import { useFormikContext } from "formik";
import toast from "react-hot-toast";
import _ from "lodash";
import productService, { type ProductApiBase } from "@/services/product.service";
import { toAbsoluteApiUrl } from "@/services/http-service";
import { prepareProductImage } from "@/pages/products/utils/productImage";

// Quill is only downloaded when a product form is opened.
const RichTextEditor = lazy(() => import("@/shared/components/richText/RichTextEditor"));

/** Form fields this component writes: `descriptionHtml` (saved) and `description` (plain text,
 *  validated for length by the product Zod schemas). */
export interface DescriptionFormValues {
  description: string;
  descriptionHtml: string;
}

interface ProductDescriptionFieldProps {
  label?: string;
  /** Route group the images are uploaded through ("/software" uses the Software permission). */
  apiBase?: ProductApiBase;
}

type ApiError = { response?: { data?: { message?: string } }; message?: string };

/** Rich text description for the product / software forms (Formik). Images are resized like product
 *  photos and uploaded straight away; the description itself is saved with the form. */
const ProductDescriptionField = ({ label = "Description", apiBase = "/products" }: ProductDescriptionFieldProps) => {
  const { values, errors, touched, setFieldValue, setFieldTouched } = useFormikContext<DescriptionFormValues>();
  // Read once: the editor is uncontrolled after mount (the form modal remounts it per product).
  const initialHtml = values.descriptionHtml;
  const error = _.get(errors, "description") as string | undefined;
  const showError = Boolean(error && (_.get(touched, "description") || values.description));

  const handleChange = useCallback(
    (html: string, text: string) => {
      void setFieldValue("descriptionHtml", html, false);
      void setFieldValue("description", text);
      void setFieldTouched("description", true, false);
    },
    [setFieldValue, setFieldTouched]
  );

  const handleImageUpload = useCallback(
    async (file: File) => {
      const blob = await prepareProductImage(file);
      const { data } = await productService.uploadDescriptionImage(blob, apiBase);
      return toAbsoluteApiUrl(data.data.path);
    },
    [apiBase]
  );

  const handleImageError = useCallback((err: unknown) => {
    toast.error((err as ApiError).response?.data?.message || (err as ApiError).message || "Image upload failed");
  }, []);

  return (
    <div>
      <label className="block text-xs font-semibold text-slate-700 mb-1">{label}</label>
      <Suspense
        fallback={<div className="h-52 animate-pulse rounded-lg border border-slate-200 bg-slate-50" />}
      >
        <RichTextEditor
          value={initialHtml}
          onChange={handleChange}
          onImageUpload={handleImageUpload}
          onImageUploadError={handleImageError}
          placeholder="Describe the product — features, specifications, what's in the box…"
        />
      </Suspense>
      {showError && <div className="formik-input-error">{error}</div>}
    </div>
  );
};

export default ProductDescriptionField;
