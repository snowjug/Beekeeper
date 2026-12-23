import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useController } from './context';

const REMARK_PLUGINS = [remarkGfm];

/**
 * Markdown for answer cards. Raw HTML is never rendered (react-markdown escapes it), images are
 * dropped (the CSP forbids remote images anyway) and links open in the default browser through the
 * main process after validation - navigation inside the window is blocked. With `inertLinks` a link
 * is only its words.
 */
export function Markdown({ text, inertLinks = false }: { text: string; inertLinks?: boolean }) {
  const controller = useController();

  const components: Components = {
    a: ({ href, children }) =>
      inertLinks ? (
        <span>{children}</span>
      ) : (
        <a
          href={href}
          className="text-accent-text underline decoration-accent-text/40 underline-offset-2 hover:decoration-accent-text"
          onClick={(event) => {
            event.preventDefault();
            if (href) void controller.openUrl(href);
          }}
        >
          {children}
        </a>
      ),
    img: () => null,
    p: ({ children }) => <p className="my-2 first:mt-0 last:mb-0">{children}</p>,
    ul: ({ children }) => <ul className="my-2 list-disc space-y-1 pl-5">{children}</ul>,
    ol: ({ children }) => <ol className="my-2 list-decimal space-y-1 pl-5">{children}</ol>,
    h1: ({ children }) => <h3 className="mt-3 mb-1.5 text-base font-semibold">{children}</h3>,
    h2: ({ children }) => <h3 className="mt-3 mb-1.5 text-base font-semibold">{children}</h3>,
    h3: ({ children }) => <h4 className="mt-3 mb-1 text-sm font-semibold">{children}</h4>,
    blockquote: ({ children }) => (
      <blockquote className="my-2 border-l-2 border-accent/60 pl-3 text-fg-muted">
        {children}
      </blockquote>
    ),
    code: ({ children, className }) => (
      <code
        className={`rounded-md bg-sunken px-1.5 py-0.5 font-mono text-[0.85em] ${className ?? ''}`}
      >
        {children}
      </code>
    ),
    pre: ({ children }) => (
      <pre className="my-2 overflow-x-auto rounded-control bg-sunken p-3 font-mono text-[13px] leading-relaxed">
        {children}
      </pre>
    ),
    table: ({ children }) => (
      // A table that is too wide scrolls sideways and keeps its words whole, unlike the text around it.
      <div className="my-2 overflow-x-auto [overflow-wrap:normal]">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
    ),
    th: ({ children }) => (
      <th className="border-b border-line px-2 py-1 text-left font-semibold">{children}</th>
    ),
    td: ({ children }) => <td className="border-b border-line/60 px-2 py-1">{children}</td>,
  };

  return (
    // A path or a link has no space to break at, and the bar hides what runs over its side: the text breaks anywhere.
    <div className="text-[15px] leading-relaxed [overflow-wrap:anywhere]" data-selectable="true">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
