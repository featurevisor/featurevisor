import * as React from "react";

/** An element's width as it changes, for what cannot be laid out by a container query */
export function useContainerWidth<Element extends HTMLElement>() {
  const ref = React.useRef<Element | null>(null);
  const [width, setWidth] = React.useState(0);

  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return [ref, width] as const;
}
