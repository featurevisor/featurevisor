/**
 * @jest-environment node
 */
import * as React from "react";
import { renderToString } from "react-dom/server";
import { createFeaturevisor } from "@featurevisor/sdk";
import { FeaturevisorProvider } from "@featurevisor/react";
import type { DatafileContent } from "@featurevisor/types";

import { useSchema, useSearch, useValidation } from "./index";

const datafile = {
  schemaVersion: "4",
  revision: "1",
  segments: {},
  features: {},
  variables: {},
  schemas: {
    signUp: {
      hash: "s1",
      type: "object",
      properties: { username: { type: "string", minLength: 3 }, city: { type: "string" } },
      required: ["username"],
    },
  },
} as DatafileContent;

test("useSchema and useValidation render on the server, answering rules and running no check or search", () => {
  const f = createFeaturevisor({ datafile, logLevel: "fatal" });
  let asked = 0;
  const options = {
    refine: [
      {
        key: "usernameFree",
        path: "username",
        check: async () => {
          asked++;
          return true;
        },
      },
    ],
    optionSources: [
      {
        key: "cities",
        path: "city",
        search: async () => {
          asked++;
          return ["Amsterdam"];
        },
      },
    ],
  };
  function Form() {
    const handle = useSchema("signUp", options);
    const short = useValidation(handle.field("username"), "ad");
    const free = useValidation(handle.field("username"), "adalace");
    const whole = useValidation("signUp", { city: "Utrecht" });
    const search = useSearch(handle.field("city"), "Ams");
    const shown = [
      handle.field("username").constraints.minLength,
      short.issues?.[0].code,
      free.validating,
      whole.issues?.[0].code,
      search.searching,
    ];
    return <p>{shown.join(" ")}</p>;
  }

  const html = renderToString(
    <FeaturevisorProvider instance={f}>
      <Form />
    </FeaturevisorProvider>,
  );

  // A check in code waits for the browser, where the effect runs it.
  expect(html).toBe("<p>3 minLength true required true</p>");
  expect(asked).toBe(0);
});
