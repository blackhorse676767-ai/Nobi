import React, { useEffect, useRef, useState } from 'react';
import {
  Bold,
  Code,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  RemoveFormatting,
  Underline,
} from 'lucide-react';

interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeightClass?: string;
}

function sanitizeEditorHtml(raw: string): string {
  return raw
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
}

export const RichTextEditor: React.FC<RichTextEditorProps> = ({
  value,
  onChange,
  placeholder = 'Write your email message here...',
  minHeightClass = 'min-h-[220px]',
}) => {
  const editorRef = useRef<HTMLDivElement>(null);
  const [sourceMode, setSourceMode] = useState(false);
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkUrl, setLinkUrl] = useState('https://');
  const [linkLabel, setLinkLabel] = useState('');

  useEffect(() => {
    const clean = sanitizeEditorHtml(value || '');
    if (!sourceMode && editorRef.current && editorRef.current.innerHTML !== clean) {
      editorRef.current.innerHTML = clean;
    }
  }, [value, sourceMode]);

  const execCmd = (command: string, val?: string) => {
    editorRef.current?.focus();
    document.execCommand(command, false, val);
    if (editorRef.current) {
      onChange(editorRef.current.innerHTML);
    }
  };

  const insertToken = (token: string) => {
    if (sourceMode) {
      onChange(`${value}${token}`);
      return;
    }
    execCmd('insertText', token);
  };

  const handleInsertLink = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = linkUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) return;

    const safeHref = trimmed.replace(/"/g, '&quot;');
    const text = (linkLabel.trim() || trimmed)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const html = `<a href="${safeHref}" style="color:#2563eb;text-decoration:underline;">${text}</a>`;

    if (sourceMode) {
      onChange(`${value}${html}`);
    } else {
      execCmd('insertHTML', html);
    }
    setShowLinkInput(false);
    setLinkUrl('https://');
    setLinkLabel('');
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => execCmd('bold')}
            disabled={sourceMode}
            title="Bold"
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
          >
            <Bold className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => execCmd('italic')}
            disabled={sourceMode}
            title="Italic"
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
          >
            <Italic className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => execCmd('underline')}
            disabled={sourceMode}
            title="Underline"
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
          >
            <Underline className="h-4 w-4" />
          </button>
          <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden="true" />
          <button
            type="button"
            onClick={() => execCmd('insertUnorderedList')}
            disabled={sourceMode}
            title="Bulleted list"
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
          >
            <List className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => execCmd('insertOrderedList')}
            disabled={sourceMode}
            title="Numbered list"
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
          >
            <ListOrdered className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setShowLinkInput((prev) => !prev)}
            title="Insert tracked link"
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
          >
            <LinkIcon className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => execCmd('removeFormat')}
            disabled={sourceMode}
            title="Clear formatting"
            className="rounded p-1.5 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-40"
          >
            <RemoveFormatting className="h-4 w-4" />
          </button>
          <span className="mx-1 h-4 w-px bg-slate-200" aria-hidden="true" />
          <button
            type="button"
            onClick={() => insertToken('{{name}}')}
            className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            + Name
          </button>
          <button
            type="button"
            onClick={() => insertToken('{{email}}')}
            className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 whitespace-nowrap"
          >
            + Email
          </button>
        </div>

        <button
          type="button"
          onClick={() => setSourceMode((prev) => !prev)}
          className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
            sourceMode
              ? 'bg-slate-900 text-white'
              : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
          }`}
        >
          <Code className="h-3.5 w-3.5" />
          {sourceMode ? 'Visual Editor' : 'HTML Source'}
        </button>
      </div>

      {showLinkInput && (
        <form
          onSubmit={handleInsertLink}
          className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-blue-50/40 px-3 py-2"
        >
          <input
            type="url"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="https://example.com"
            required
            className="min-w-[200px] flex-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
          />
          <input
            type="text"
            value={linkLabel}
            onChange={(e) => setLinkLabel(e.target.value)}
            placeholder="Link text (optional)"
            className="min-w-[150px] rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap"
          >
            Insert Link
          </button>
          <button
            type="button"
            onClick={() => setShowLinkInput(false)}
            className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
          >
            Cancel
          </button>
        </form>
      )}

      {sourceMode ? (
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="<p>Hi {{name}},</p>"
          className={`w-full resize-y bg-white p-4 font-mono text-xs leading-relaxed text-slate-800 focus:outline-none ${minHeightClass}`}
        />
      ) : (
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          data-placeholder={placeholder}
          onInput={(e) => onChange((e.currentTarget as HTMLDivElement).innerHTML)}
          className={`w-full overflow-y-auto p-4 text-sm leading-relaxed text-slate-800 focus:outline-none empty:before:text-slate-400 empty:before:content-[attr(data-placeholder)] [&_a]:text-blue-600 [&_a]:underline [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5 ${minHeightClass}`}
        />
      )}
    </div>
  );
};
