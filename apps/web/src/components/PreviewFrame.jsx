// @ts-check
import React, { useEffect, useState } from "react";

export function PreviewFrame({ src, workbench = false, reloadToken = 0, iframeRef }) {
  const [loaded, setLoaded] = useState(false);
  const href = src ? new URL(src, window.location.origin).href : 'about:blank';
  React.useEffect(() => {
    setLoaded(false);
  }, [href, reloadToken]);
  return (
    <div className={`preview-frame-wrap${workbench ? ' workbench-preview' : ''}`}>
      {src ? <iframe ref={iframeRef} key={`${href}:${reloadToken}`} src={href} title="Deck preview" onLoad={() => setLoaded(true)} /> : null}
      {!src || !loaded ? (
        <div className="empty-preview">
          {src ? (
            <span className="spinner-border text-light" role="status">
              <span className="visually-hidden">Loading preview...</span>
            </span>
          ) : (
            <span>No preview loaded</span>
          )}
        </div>
      ) : null}
    </div>
  );
}
