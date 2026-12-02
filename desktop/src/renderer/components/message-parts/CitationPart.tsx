type CitationPartProps = {
  title: string;
  url: string;
  snippet?: string;
};

export function CitationPart({ title, url, snippet }: CitationPartProps) {
  return (
    <div className="part-citation">
      <a href={url} target="_blank" rel="noreferrer noopener">
        {title}
      </a>
      {snippet ? <span className="part-citation-snippet">{snippet}</span> : null}
    </div>
  );
}
