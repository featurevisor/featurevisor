// The schemas instance the hooks use, and the words a provider has it word issues with.

import * as React from "react";
import type { Featurevisor } from "@featurevisor/sdk";
import { useSdk } from "@featurevisor/react";
import { createSchemas } from "@featurevisor/schemas";
import type { CodeMessages, Schemas, SchemasOptions } from "@featurevisor/schemas";

import { useCommitEffect, useLayoutEffect } from "./effects.js";

const SchemasContext = React.createContext<Schemas<any, any> | undefined>(undefined);

/** What words issues: messages per issue code, and a translating function. */
interface Wording {
  readonly messages?: CodeMessages;
  readonly translate?: SchemasOptions["translate"];
}

/** A provider's wording as committed: a new object when its messages or translate change. */
export interface Words extends Wording {
  /** The same object while the messages say the same, which choose an issue's message. */
  readonly said: object;
}

/**
 * The wording an instance a provider creates reads, a store the hooks listen
 * to: the committed render's, so a render React has not committed never words
 * what is on screen, or a hook's while it validates without translating.
 */
interface WordingCell {
  committed: Words;
  /** The words the listeners last heard of. */
  told: Words;
  rendering?: Wording;
  readonly listeners: Set<() => void>;
  readonly subscribe: (listener: () => void) => () => void;
}

function createWordingCell(messages: CodeMessages | undefined, translate: Wording["translate"]) {
  const committed: Words = { messages, translate, said: {} };
  const listeners = new Set<() => void>();
  const cell: WordingCell = {
    committed,
    told: committed,
    listeners,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return cell;
}

/** The provider's words, the same object for its life, so a new translate renders no hook that words alike. */
export const WordsContext = React.createContext<WordingCell | undefined>(undefined);

/** Runs `work` with the provider's instance reading this wording, as a hook validating unworded asks. */
export function speak<T>(cell: WordingCell | undefined, wording: Wording, work: () => T): T {
  if (!cell) return work();
  const before = cell.rendering;
  cell.rendering = wording;
  try {
    return work();
  } finally {
    cell.rendering = before;
  }
}

/** Whether two sets of messages hold the same message for each code. */
function sameMessages(one: CodeMessages | undefined, other: CodeMessages | undefined): boolean {
  if (one === other) return true;
  if (!one || !other) return false;
  const codes = Object.keys(one) as Array<keyof CodeMessages>;
  return (
    codes.length === Object.keys(other).length &&
    codes.every((code) => Object.is(one[code], other[code]))
  );
}

/** One instance per SDK instance, for hooks under a FeaturevisorProvider without a SchemasProvider. */
const fallbacks = new WeakMap<Featurevisor, Schemas<any, any>>();

function fallbackFor(f: Featurevisor): Schemas<any, any> {
  let schemas = fallbacks.get(f);
  if (!schemas) {
    schemas = createSchemas(f);
    fallbacks.set(f, schemas);
  }
  return schemas;
}

/**
 * Either the messages for the instance the provider creates, or an instance
 * created elsewhere, which has its own: never both, since a given instance
 * would not read them.
 */
export type SchemasProviderProps =
  | {
      /**
       * Messages per issue code, for the instance this provider creates. Validation reads
       * those of the last render React committed, and other messages word the issues
       * `useValidation` shows again.
       */
      messages?: CodeMessages;
      /**
       * The translating function, for the instance this provider creates. Validation reads
       * the one of the last render React committed. Another function words the issues
       * `useValidation` shows again, such as after a language switch, and renders only a
       * hook whose issues it words otherwise, so one written inline costs no render.
       */
      translate?: SchemasOptions["translate"];
      schemas?: undefined;
      children: React.ReactNode;
    }
  | {
      /** An instance created elsewhere, which needs no FeaturevisorProvider above. */
      schemas: Schemas<any, any>;
      messages?: undefined;
      translate?: undefined;
      children: React.ReactNode;
    };

/**
 * Configures the schemas instance for the hooks below. An application with a
 * FeaturevisorProvider and nothing to configure needs none.
 */
export function SchemasProvider(props: SchemasProviderProps): React.ReactElement {
  const sdk = useSdk();
  const { messages, translate } = props;
  const [cell] = React.useState(() => createWordingCell(messages, translate));
  // Messages written inline are the same words while they hold the same messages.
  useCommitEffect(() => {
    const before = cell.committed;
    const same = sameMessages(before.messages, messages);
    if (before.translate !== translate || !same)
      cell.committed = { messages, translate, said: same ? before.said : {} };
  });
  // Each hook words its issues with them again, and renders again only where they read otherwise.
  useLayoutEffect(() => {
    if (cell.told === cell.committed) return;
    cell.told = cell.committed;
    cell.listeners.forEach((listener) => listener());
  });

  const schemas = React.useMemo(() => {
    if (props.schemas) return props.schemas;
    if (!sdk) return undefined;
    // Read on every validation: the committed render's words, or a hook's while it validates.
    return createSchemas(sdk, {
      get messages() {
        return (cell.rendering || cell.committed).messages;
      },
      get translate() {
        return (cell.rendering || cell.committed).translate;
      },
    });
  }, [props.schemas, sdk, cell]);

  return (
    <SchemasContext.Provider value={schemas}>
      <WordsContext.Provider value={props.schemas ? undefined : cell}>
        {props.children}
      </WordsContext.Provider>
    </SchemasContext.Provider>
  );
}

/**
 * The schemas instance for the nearest SchemasProvider, or else for the nearest
 * FeaturevisorProvider's SDK instance. Reads through it do not render the
 * component again.
 */
export function useSchemas<
  TSchemas extends object = Record<string, unknown>,
  TVocabularies extends object = Record<string, unknown>,
>(): Schemas<TSchemas, TVocabularies> {
  const provided = React.useContext(SchemasContext);
  const sdk = useSdk();
  if (provided) return provided as Schemas<TSchemas, TVocabularies>;
  if (sdk) return fallbackFor(sdk) as Schemas<TSchemas, TVocabularies>;
  throw new Error(
    "@featurevisor/schemas-react needs a SchemasProvider or a FeaturevisorProvider above it.",
  );
}
