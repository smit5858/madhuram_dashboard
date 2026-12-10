import { useMemo } from "react";
import { toDisplayHtml } from "@/shared/utils/richText";
import "./richText.css";

interface RichTextContentProps {
  /** Rich description HTML (sanitized again here before rendering). */
  html?: string | null;
  /** Plain-text fallback for descriptions saved before the rich editor existed. */
  text?: string | null;
  className?: string;
  /** Shown when there is neither html nor text; nothing is rendered when omitted. */
  emptyText?: string;
}

/** Renders a product's rich description (or its older plain-text one) with formatting and images. */
const RichTextContent = ({ html, text, className = "", emptyText }: RichTextContentProps) => {
  const safeHtml = useMemo(() => (html ? toDisplayHtml(html) : ""), [html]);

  if (safeHtml) {
    // Safe: toDisplayHtml whitelists tags/attributes/styles/link schemes and our own image URLs only.
    return <div className={`rich-text ${className}`} dangerouslySetInnerHTML={{ __html: safeHtml }} />;
  }
  if (text && text.trim()) {
    return <div className={`rich-text whitespace-pre-line ${className}`}>{text}</div>;
  }
  return emptyText ? <p className={`text-slate-400 ${className}`}>{emptyText}</p> : null;
};

export default RichTextContent;
