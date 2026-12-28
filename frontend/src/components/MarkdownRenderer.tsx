import {
  Children,
  isValidElement,
  memo,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { Check, Copy } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownRendererProps {
  content: string;
  /** Off while a reply is still typing out: highlighting code on every step was slow. */
  highlight?: boolean;
}

interface CodeBlockProps {
  code: string;
  language?: string;
  children: ReactNode;
}

interface CodeElementProps {
  className?: string;
  children?: ReactNode;
}

function getTextContent(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }

  if (Array.isArray(node)) {
    return node.map(getTextContent).join('');
  }

  if (isValidElement<{ children?: ReactNode }>(node)) {
    return getTextContent(node.props.children);
  }

  return '';
}

function CodeBlock({ code, language, children }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  return (
    <div className="code-block">
      <div className="code-block-header">
        <span className="font-mono text-[11.5px] lowercase tracking-wide">{language || 'code'}</span>
        <button type="button" onClick={handleCopy} className="code-copy" aria-label="Copy code">
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="m-0 overflow-x-auto px-4 py-3.5">
        {/* The block already has its own frame, so the highlighter's own box is switched off. */}
        <code className="hljs !rounded-none !border-0 !bg-transparent !p-0 !shadow-none font-mono text-[13px] leading-relaxed">
          {children}
        </code>
      </pre>
    </div>
  );
}

// Built once. New objects on every render made the formatter redo its setup for each message.
const REMARK_PLUGINS = [remarkGfm];
const NO_PLUGINS: never[] = [];

// Only elements that need behaviour or extra markup are replaced. Spacing and type for headings,
// lists, quotes and inline code live in index.css (.markdown-body), in one place.
const MARKDOWN_COMPONENTS: Components = {
  pre({ children }) {
    const codeNode = Children.toArray(children).find((node) => isValidElement<CodeElementProps>(node));
    if (!isValidElement<CodeElementProps>(codeNode)) {
      return <pre>{children}</pre>;
    }

    const language = /language-([\w+#.-]+)/.exec(codeNode.props.className || '')?.[1];
    const code = getTextContent(codeNode.props.children).replace(/\n$/, '');

    return (
      <CodeBlock code={code} language={language}>
        {codeNode.props.children}
      </CodeBlock>
    );
  },

  // Wide tables scroll sideways inside a rounded frame instead of stretching the page.
  table({ children }) {
    return (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    );
  },

  a({ children, href }) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer">
        {children}
      </a>
    );
  },
};
export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  highlight = true,
}: MarkdownRendererProps) {
  const [highlightPlugin, setHighlightPlugin] = useState<
    typeof import('rehype-highlight').default | null
  >(null);

  useEffect(() => {
    if (!content.includes('```') || highlightPlugin) return;

    let isCurrent = true;
    import('rehype-highlight')
      .then(({ default: plugin }) => {
        if (isCurrent) {
          setHighlightPlugin(() => plugin);
        }
      })
      .catch(() => {
        // The highlighter failed to load (for example a network drop). Code stays readable without colors.
      });

    return () => {
      isCurrent = false;
    };
  }, [content, highlightPlugin]);

  const rehypePlugins = useMemo(
    () => (highlight && highlightPlugin ? [highlightPlugin] : NO_PLUGINS),
    [highlight, highlightPlugin],
  );

  return (
    <div className="markdown-body">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={rehypePlugins}
        components={MARKDOWN_COMPONENTS}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
