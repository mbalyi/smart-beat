import Markdown, { type Components } from "react-markdown";

import { ExternalLink } from "@/components/external-link";
import { repositoryLink, safeUrl } from "@/lib/release-notes";

/**
 * The only elements release notes may render. Raw HTML is dropped (`skipHtml`), and anything
 * else (images, tables, quotes, code blocks) is unwrapped to its text.
 */
const ALLOWED = ["h3", "h4", "p", "ul", "ol", "li", "strong", "em", "code", "a"];

const COMPONENTS: Components = {
  h1: ({ children }) => <h3>{children}</h3>,
  h2: ({ children }) => <h3>{children}</h3>,
  h3: ({ children }) => <h3>{children}</h3>,
  h4: ({ children }) => <h4>{children}</h4>,
  h5: ({ children }) => <h4>{children}</h4>,
  h6: ({ children }) => <h4>{children}</h4>,
  a: ({ href, children }) => {
    const link = href ? repositoryLink(href) : null;
    // A link to anywhere else stays readable text: the app does not open other sites from notes.
    if (!link) return <span>{children}</span>;
    return (
      <ExternalLink
        href={link}
        className="font-medium text-primary underline underline-offset-4 hover:no-underline"
      >
        {children}
      </ExternalLink>
    );
  },
};

/**
 * Release notes as Markdown. They come from the network, so this renders a small safe subset:
 * no raw HTML, no images, only `https:` links, and only links to the repository open. Headings
 * sit under the dialog's title: `#` to `###` become `h3`, smaller ones `h4`.
 */
export function ReleaseNotes({ markdown }: { markdown: string }) {
  return (
    <div className="flex flex-col gap-2 text-sm leading-relaxed [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.85em] [&_h3]:mt-2 [&_h3]:text-base [&_h3]:font-semibold [&_h3:first-child]:mt-0 [&_h4]:mt-1 [&_h4]:font-semibold [&_li]:mt-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_ul]:list-disc [&_ul]:pl-5">
      <Markdown
        skipHtml
        // h1/h2/h5/h6 are mapped to h3/h4 above, so they render; everything else is unwrapped.
        allowedElements={[...ALLOWED, "h1", "h2", "h5", "h6"]}
        unwrapDisallowed
        urlTransform={safeUrl}
        components={COMPONENTS}
      >
        {markdown}
      </Markdown>
    </div>
  );
}
