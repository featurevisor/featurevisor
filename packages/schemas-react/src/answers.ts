// The answers of checks and option sources a component keeps.

import {
  isNeverAborted,
  isPromise,
  readValues,
  type CheckWrapper,
} from "@featurevisor/schemas/internal";

import { valueKey, keyOnce } from "./keys.js";

interface Call {
  /** The check's or source's key, for forgetting its answers. */
  key: string;
  /** What its answer is kept by. */
  id: string;
  answered: boolean;
  answer?: unknown;
  promise?: Promise<unknown>;
  controller?: AbortController;
  /** How many callers wait for it, those that can never abort included. */
  waiting: number;
}

/** A component's kept answers, which its handles, their views and their fields share. */
export interface AnswerKeeper {
  readonly wrap: CheckWrapper;
  /** Forgets the answers of the check or source with this key, or of every one, so the next validation asks again. */
  forget(key?: string): void;
  /** Where the hook that is validating wants to hear what the checks it asks have been seen to read. */
  reading?: Set<Seen>;
  /** Counts the calls validations have waited on, so a hook can tell whether one waits for a check. */
  readonly waited: number;
  /** Whether a check or source has been seen to read the context, so a hook asks again when it changes. */
  readonly readsContext: boolean;
  /** Whether one has been seen to read the input without naming it in `reads`, so views follow all of it. */
  readonly readsInput: boolean;
}

/** What a check has been seen to read from what it is given beside its value. */
export interface Seen {
  input: boolean;
  context: boolean;
}

/**
 * Keeps each check's and each lookup's answer for the component's life, by
 * what the answer read: the value, the values its `reads` name, and the whole
 * input and the context once the check has been seen to read them. It shares
 * one call between validations waiting on the same answer. A call nobody
 * waits for any more is aborted, and a call that failed is asked again next time.
 */
export function createAnswerKeeper(onForget: () => void): AnswerKeeper {
  const calls = new Map<string, Call>();
  // By kind and key, as answers are, since options written inline are new objects each render.
  const seen = new Map<string, Seen>();

  // An answer is kept by all its check read, which for one that reads the input is the whole form,
  // so a form open all day lets go of those nobody has asked for in a while. A call still under way
  // stays, since others may wait for it.
  const keep = (call: Call) => {
    calls.set(call.id, call);
    if (calls.size <= MAX_ANSWERS) return;
    for (const [id, { answered }] of Array.from(calls))
      if (answered && id !== call.id && calls.size > MAX_ANSWERS / 2) calls.delete(id);
  };

  const wrap: CheckWrapper = (owner, check) => {
    // The core wraps a check once for each validation, so its rows share a key of the input.
    const inputKey = keyOnce();
    const contextKey = keyOnce();
    // The calls this validation still waits on, and those answered that read the input, which
    // are looked at once all have answered: writing a large input out for each would add up.
    let waitingFor = 0;
    const readInput: Array<{ call: Call; inputAsked: string }> = [];

    return function ask(value, info): unknown {
      // A refinement and an option source can share a key, so each kind keeps its own answers.
      const name = `${"check" in owner ? "refine" : "optionSource"}\u0000${owner.key}`;
      let reads = seen.get(name);
      if (!reads) seen.set(name, (reads = { input: false, context: false }));
      const what = reads;
      // A check that names what it reads is kept by those values, and one that names nothing by the input it reads.
      const named = Array.isArray(owner.reads) && owner.reads.length > 0;
      if (!named) keeper.reading?.add(what);
      // What was asked about, as it was then, whatever the application changes while it waits.
      const valueAsked = valueKey(value);
      const namedAsked = named ? valueKey(readValues(owner, info.input)) : "";
      let inputAsked: string | undefined;
      let contextAsked: string | undefined;
      const idOfCall = () =>
        [
          name,
          valueAsked,
          namedAsked,
          what.input && !named ? (inputAsked ??= inputKey(info.input)) : "",
          what.context ? (contextAsked ??= contextKey(info.context)) : "",
        ].join("\u0000");
      // Whether the application changed what was asked about while the check waited, so its
      // answer can be about either, and is not kept.
      const changed = () =>
        valueKey(value) !== valueAsked ||
        (named && valueKey(readValues(owner, info.input)) !== namedAsked);
      const id = idOfCall();
      const kept = calls.get(id);
      if (kept && kept.answered) {
        // The answers asked for last stay longest.
        calls.delete(id);
        calls.set(id, kept);
        return kept.answer;
      }

      let call = kept;
      let answer: Promise<unknown>;
      if (call) {
        const shared = call;
        // A check can read the input or the context after it has waited for something. The answer
        // is then for whoever asked first alone, and a caller with others asks with its own.
        const isOurs = () => shared.id === idOfCall() || info.signal.aborted;
        answer = shared.promise!.then(
          (given) => (isOurs() ? given : ask(value, info)),
          (error) => {
            if (isOurs()) throw error;
            return ask(value, info);
          },
        );
      } else {
        const controller = new AbortController();
        const given = { ...info, signal: controller.signal };
        // Reading the input or the context makes them part of what keeps this check's answers.
        // Defined on the copy, since a spread compiled for older browsers calls a getter at once.
        Object.defineProperties(given, {
          input: {
            enumerable: true,
            get: () => {
              what.input = true;
              if (!named) {
                keeper.readsInput = true;
                inputAsked ??= inputKey(info.input);
              }
              return info.input;
            },
          },
          context: {
            enumerable: true,
            get: () => ((what.context = keeper.readsContext = true), info.context),
          },
        });
        const outcome = check(value, given);
        // What it read while answering keys its answer.
        const asked: Call = { key: owner.key, id: idOfCall(), answered: false, waiting: 0 };
        if (!isPromise(outcome)) {
          keep({ ...asked, answered: true, answer: outcome });
          return outcome;
        }
        // It is kept by what it read by the end, unless it was forgotten, and a newer call took
        // its place.
        const settle = (answered: boolean) => {
          const held = calls.get(asked.id) === asked;
          if (held) calls.delete(asked.id);
          asked.id = idOfCall();
          asked.promise = undefined;
          if (held && answered && !changed() && !calls.has(asked.id)) {
            keep(asked);
            if (inputAsked !== undefined) readInput.push({ call: asked, inputAsked });
          }
          if (--waitingFor > 0 || readInput.length === 0) return;
          const now = valueKey(info.input);
          for (const each of readInput.splice(0))
            if (each.inputAsked !== now && calls.get(each.call.id) === each.call)
              calls.delete(each.call.id);
        };
        waitingFor++;
        answer = asked.promise = outcome.then(
          (given) => {
            settle(true);
            asked.answered = true;
            return (asked.answer = given);
          },
          (error) => {
            settle(false);
            throw error;
          },
        );
        asked.controller = controller;
        keep(asked);
        call = asked;
      }

      const shared = call;
      keeper.waited++;
      shared.waiting++;
      // A caller that can never abort, such as `lookup` without a signal, waits for good, so
      // the others leaving never aborts the call.
      if (isNeverAborted(info.signal)) return answer;
      info.signal.addEventListener(
        "abort",
        () => {
          shared.waiting--;
          if (shared.waiting === 0 && shared.promise) {
            if (calls.get(shared.id) === shared) calls.delete(shared.id);
            shared.controller?.abort(info.signal.reason);
          }
        },
        { once: true },
      );
      return answer;
    };
  };

  const keeper = {
    waited: 0,
    readsContext: false,
    readsInput: false,
    reading: undefined as Set<Seen> | undefined,
    forget(key?: string) {
      calls.forEach((call, id) => {
        if (key === undefined || call.key === key) calls.delete(id);
      });
      // The hooks validate again, and ask again where an answer was forgotten.
      onForget();
    },
    wrap,
  };
  return keeper;
}

/** The most answers of checks a component keeps, past which it lets go of the half asked for longest ago. */
const MAX_ANSWERS = 2_000;
