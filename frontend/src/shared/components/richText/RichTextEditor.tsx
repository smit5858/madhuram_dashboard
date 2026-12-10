import { useEffect, useRef, useState, type CSSProperties } from "react";
import Quill, { Delta } from "quill";
import type { Range } from "quill";
import "quill/dist/quill.snow.css";
import { Loader2, X } from "lucide-react";
import { DESCRIPTION_MEDIA_RE, toDisplayHtml } from "@/shared/utils/richText";
import "./richText.css";

/** Font size picker values (false = normal). Inline styles so the saved HTML renders anywhere (public
 *  page, copied into an email) without the editor's CSS. Kept in sync with the backend sanitizer's
 *  font-size whitelist (services/productDescription.service.js). */
const FONT_SIZES = ["12px", false, "18px", "24px", "32px"] as const;

const EMOJIS = [
  "😀", "😊", "😍", "🤩", "👍", "👌", "🙏", "👏", "💪", "🔥", "⭐", "🌟", "✨", "💯", "✅", "✔️",
  "❌", "⚠️", "❗", "❓", "💡", "📌", "📍", "🎯", "🏆", "🥇", "🎉", "🎁", "💰", "💵", "💳", "🏷️",
  "🛒", "📦", "🚚", "🚀", "⏱️", "📅", "📞", "📱", "💬", "📧", "🌐", "🔗", "🔒", "🛡️", "🔧", "🛠️",
  "⚙️", "🔩", "🔌", "🔋", "💻", "🖥️", "🖨️", "📷", "🚗", "🚘", "🚙", "🏎️", "🛻", "🚛", "🏍️", "⛽",
  "🧰", "🔍", "📊", "📈", "📝", "📄", "🆕", "🆓", "🔝", "➡️", "⬅️", "⬆️", "⬇️", "▶️", "🔴", "🟢",
  "🔵", "🟡", "⚫", "⚪", "❤️", "💙", "💚", "🧡", "🇮🇳", "👉", "👈", "☝️", "🤝", "😎", "🥳", "😇",
];

// Extra toolbar icons, registered once (Quill reads them from its icon registry by format name).
const ICONS: Record<string, string> = {
  undo: '<svg viewBox="0 0 18 18"><polygon class="ql-fill ql-stroke" points="6 10 4 12 2 10 6 10"></polygon><path class="ql-stroke" d="M8.09,13.91A4.6,4.6,0,0,0,9,14,5,5,0,1,0,4,9"></path></svg>',
  redo: '<svg viewBox="0 0 18 18"><polygon class="ql-fill ql-stroke" points="12 10 14 12 16 10 12 10"></polygon><path class="ql-stroke" d="M9.91,13.91A4.6,4.6,0,0,1,9,14a5,5,0,1,1,5-5"></path></svg>',
  emoji: '<svg viewBox="0 0 18 18"><circle class="ql-stroke" cx="9" cy="9" r="7"></circle><circle class="ql-fill" cx="6.5" cy="7.5" r="1"></circle><circle class="ql-fill" cx="11.5" cy="7.5" r="1"></circle><path class="ql-stroke" d="M5.8,10.8a3.8,3.8,0,0,0,6.4,0"></path></svg>',
};

let registered = false;
const registerQuillFormats = () => {
  if (registered) return;
  registered = true;
  // Alignment and size as inline styles instead of Quill's ql-* classes (see FONT_SIZES).
  Quill.register(Quill.import("attributors/style/align") as never, true);
  const SizeStyle = Quill.import("attributors/style/size") as { whitelist: unknown[] };
  SizeStyle.whitelist = FONT_SIZES.filter(Boolean) as string[];
  Quill.register(SizeStyle as never, true);
  Object.assign(Quill.import("ui/icons") as Record<string, string>, ICONS);
};

export interface RichTextEditorProps {
  /** Initial HTML — read once on mount (the editor is uncontrolled afterwards; remount with `key` to reset). */
  value: string;
  /** html is "" when the editor holds no text and no images; text is the visible plain text. */
  onChange: (html: string, text: string) => void;
  /** Uploads an image picked/pasted/dropped into the editor and resolves its absolute URL. */
  onImageUpload: (file: File) => Promise<string>;
  onImageUploadError?: (err: unknown) => void;
  placeholder?: string;
  /** Minimum height of the writing area, in px. */
  minHeight?: number;
}

/**
 * Quill 2 rich text editor (snow theme): headings, font sizes, bold/italic/underline/strike, text and
 * background colors, alignment, lists, links, emoji, images (uploaded to the server, never inlined as
 * base64) and undo/redo. Emits semantic HTML with inline styles.
 */
const RichTextEditor = ({
  value,
  onChange,
  onImageUpload,
  onImageUploadError,
  placeholder = "Write a description…",
  minHeight = 160,
}: RichTextEditorProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const quillRef = useRef<Quill | null>(null);
  const lastRangeRef = useRef<Range | null>(null);
  const initialValueRef = useRef(value);
  const callbacksRef = useRef({ onChange, onImageUpload, onImageUploadError });
  const [uploadingCount, setUploadingCount] = useState(0);
  const [isEmojiOpen, setIsEmojiOpen] = useState(false);

  useEffect(() => {
    callbacksRef.current = { onChange, onImageUpload, onImageUploadError };
  }, [onChange, onImageUpload, onImageUploadError]);

  useEffect(() => {
    const wrapper = containerRef.current;
    if (!wrapper) return;
    registerQuillFormats();

    // Created here (not in JSX) so a StrictMode double-mount never stacks two toolbars.
    const editorEl = document.createElement("div");
    wrapper.appendChild(editorEl);

    const insertImages = async (files: File[], range: Range | null) => {
      const quill = quillRef.current;
      if (!quill) return;
      let index = range?.index ?? quill.getLength() - 1;
      for (const file of files) {
        setUploadingCount((n) => n + 1);
        try {
          const url = await callbacksRef.current.onImageUpload(file);
          if (quillRef.current !== quill) return; // unmounted while uploading
          quill.insertEmbed(index, "image", url, "user");
          quill.setSelection(index + 1, 0, "silent");
          index += 1;
        } catch (err) {
          callbacksRef.current.onImageUploadError?.(err);
        } finally {
          setUploadingCount((n) => n - 1);
        }
      }
    };

    const quill = new Quill(editorEl, {
      theme: "snow",
      placeholder,
      modules: {
        history: { delay: 800, maxStack: 200, userOnly: true },
        toolbar: {
          container: [
            ["undo", "redo"],
            [{ header: [1, 2, 3, false] }, { size: [...FONT_SIZES] }],
            ["bold", "italic", "underline", "strike"],
            [{ color: [] }, { background: [] }],
            [{ align: [] }],
            [{ list: "ordered" }, { list: "bullet" }],
            ["link", "image", "emoji"],
            ["clean"],
          ],
          handlers: {
            undo: () => quillRef.current?.history.undo(),
            redo: () => quillRef.current?.history.redo(),
            emoji: () => setIsEmojiOpen((open) => !open),
            image: () => {
              const range = quillRef.current?.getSelection(true) ?? null;
              const input = document.createElement("input");
              input.type = "file";
              input.accept = "image/*";
              input.multiple = true;
              input.onchange = () => {
                if (input.files?.length) void insertImages(Array.from(input.files), range);
              };
              input.click();
            },
          },
        },
        // Pasted/dropped image FILES are uploaded like the toolbar button.
        uploader: {
          mimetypes: ["image/png", "image/jpeg", "image/webp", "image/gif"],
          handler: (range: Range, files: File[]) => void insertImages(files, range),
        },
      },
    });
    quillRef.current = quill;

    // Pasted HTML may carry images from other sites or base64 data — the server would strip those
    // on save, so drop them here too and keep only images already in our media store.
    quill.clipboard.addMatcher("IMG", (node, delta) =>
      DESCRIPTION_MEDIA_RE.test((node as HTMLImageElement).getAttribute("src") ?? "") ? delta : new Delta()
    );

    if (initialValueRef.current) {
      quill.clipboard.dangerouslyPasteHTML(toDisplayHtml(initialValueRef.current), "silent");
      quill.history.clear();
    }

    quill.on("selection-change", (range) => {
      if (range) lastRangeRef.current = range;
    });
    quill.on("text-change", () => {
      const text = quill.getText().trim();
      const hasImage = !!quill.root.querySelector("img");
      // Quill 2.0.3's getSemanticHTML writes every space as &nbsp; (lines then never wrap).
      const html = text || hasImage ? quill.getSemanticHTML().replace(/&nbsp;/g, " ") : "";
      callbacksRef.current.onChange(html, text);
    });

    return () => {
      quillRef.current = null;
      wrapper.innerHTML = "";
    };
    // Mount once — the editor is uncontrolled; `placeholder` changes are not applied live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const insertEmoji = (emoji: string) => {
    const quill = quillRef.current;
    if (!quill) return;
    const index = lastRangeRef.current?.index ?? quill.getLength() - 1;
    quill.insertText(index, emoji, "user");
    quill.setSelection(index + emoji.length, 0, "user");
    setIsEmojiOpen(false);
  };

  return (
    <div
      className="rich-text-editor relative rounded-lg border border-slate-200 bg-white"
      style={{ "--rte-min-height": `${minHeight}px` } as CSSProperties}
    >
      <div ref={containerRef} />

      {isEmojiOpen && (
        <div className="absolute right-2 top-11 z-20 w-72 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="text-[11px] font-semibold text-slate-500">Insert emoji</span>
            <button type="button" onClick={() => setIsEmojiOpen(false)} className="rounded p-0.5 text-slate-400 hover:bg-slate-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="grid max-h-48 grid-cols-8 gap-0.5 overflow-y-auto">
            {EMOJIS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertEmoji(emoji)}
                className="rounded p-1 text-lg leading-none hover:bg-slate-100"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      )}

      {uploadingCount > 0 && (
        <div className="absolute bottom-2 right-2 inline-flex items-center gap-1.5 rounded-full bg-slate-900/80 px-2.5 py-1 text-[11px] font-semibold text-white">
          <Loader2 className="h-3 w-3 animate-spin" /> Uploading image…
        </div>
      )}
    </div>
  );
};

export default RichTextEditor;
