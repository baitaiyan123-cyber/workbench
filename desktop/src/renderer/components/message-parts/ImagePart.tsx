import { useState } from "react";

type ImagePartProps = {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
};

export function ImagePart({ url, alt, width, height }: ImagePartProps) {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return <div className="part-image-error">{alt || url}</div>;
  }

  return (
    <img
      src={url}
      alt={alt ?? ""}
      width={width}
      height={height}
      onError={() => setFailed(true)}
    />
  );
}
