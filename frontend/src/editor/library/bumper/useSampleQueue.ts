import { useState } from "react";

/** The server draws two at a time; more questions would only hold up the browser's other ones. */
const SAMPLES_AT_ONCE = 2;

type Answer = "ok" | "broken";

export interface SampleQueue {
  /** Whether it is the turn of this address, and it was not found broken. */
  isShown: (url: string) => boolean;
  answer: (url: string, how: Answer) => void;
  anyBroken: boolean;
  /** Asks again for the broken ones. */
  askAgain: () => void;
}

/** Lets the samples of a list be asked for a few at a time, from first to last. */
export function useSampleQueue(urls: string[]): SampleQueue {
  /** Addresses that were answered, and whether with a picture. */
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(new Map());
  const asked = urls.filter((url) => answers.has(url)).length + SAMPLES_AT_ONCE;
  return {
    isShown: (url) => urls.indexOf(url) < asked && answers.get(url) !== "broken",
    answer: (url, how) => setAnswers((prev) => new Map(prev).set(url, how)),
    anyBroken: urls.some((url) => answers.get(url) === "broken"),
    askAgain: () => setAnswers((prev) => new Map([...prev].filter(([, how]) => how === "ok"))),
  };
}
