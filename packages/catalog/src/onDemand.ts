import * as React from "react";

/** Code that is loaded when it is first asked for, and at hand from then on */
export interface OnDemand<Module> {
  load: () => Promise<Module>;
  /** The code, once it is here */
  peek: () => Module | undefined;
}

export function onDemand<Module>(load: () => Promise<Module>): OnDemand<Module> {
  let loaded: Module | undefined;
  let loading: Promise<Module> | undefined;

  return {
    peek: () => loaded,
    load() {
      loading ??= load().then(
        (module) => (loaded = module),
        (error) => {
          // Asked for again, it may well arrive
          loading = undefined;
          throw error;
        },
      );
      return loading;
    },
  };
}

/**
 * The code, or nothing while it is on its way. Code that is here shows in the same render, and
 * the rest as soon as it arrives. `React.lazy` shows its placeholder the first time even when the
 * code is here, and React then keeps what replaces a placeholder back for 300 ms.
 */
export function useOnDemand<Module>(code: OnDemand<Module>): Module | undefined {
  const [result, setResult] = React.useState<{ module?: Module; error?: unknown }>(() => ({
    module: code.peek(),
  }));

  React.useEffect(() => {
    if (result.module) return;
    let active = true;
    code.load().then(
      (module) => active && setResult({ module }),
      (error) => active && setResult({ error }),
    );
    return () => {
      active = false;
    };
  }, [code, result.module]);

  // For the page's error boundary
  if (result.error) throw result.error;
  return result.module;
}
