import { useEffect, useState, type ReactNode } from "react";
import { pluginApi } from "@/lib/pluginApi";

/** A picture the server checked. Requests need the login, so it is fetched instead of linked; failures show `fallback`. */
export function ExtensionPicture({ path, alt, className, fallback = null }: { path?: string; alt: string; className?: string; fallback?: ReactNode }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!path) return;
    const abort = new AbortController();
    let created: string | undefined;
    void pluginApi.image(path, abort.signal).then((blob) => {
      if (abort.signal.aborted) return;
      created = URL.createObjectURL(blob);
      setUrl(created);
    }).catch(() => undefined);
    return () => { abort.abort(); if (created) URL.revokeObjectURL(created); };
  }, [path]);
  return url ? <img src={url} alt={alt} className={className} onError={() => setUrl(null)} /> : <>{fallback}</>;
}
