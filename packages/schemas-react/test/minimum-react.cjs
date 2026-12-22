/* global process */

const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const React = require("react");
const renderer = require("react-test-renderer");
const { createFeaturevisor } = require("@featurevisor/sdk");
const { FeaturevisorProvider } = require("@featurevisor/react");
const { useSchema, useValidation } = require("@featurevisor/schemas-react");

assert.equal(React.version, "16.8.0");
// Without it, the hooks read while rendering and listen in an effect.
assert.equal(React.useSyncExternalStore, undefined);
const schemasRequire = createRequire(require.resolve("@featurevisor/schemas-react"));
assert.equal(schemasRequire("react"), React);
assert.equal(schemasRequire("@featurevisor/react"), require("@featurevisor/react"));

function datafile(minLength) {
  return {
    schemaVersion: "4",
    revision: `minLength-${minLength}`,
    segments: {},
    features: {},
    variables: {},
    schemas: {
      signUp: {
        hash: `signUp-${minLength}`,
        type: "object",
        properties: { username: { type: "string", minLength } },
        required: ["username"],
      },
      coupon: { hash: "coupon", type: "string", pattern: "^[A-Z0-9]{8}$" },
    },
  };
}

function instance() {
  const f = createFeaturevisor({ logLevel: "fatal", datafile: datafile(3) });
  const on = f.on.bind(f);
  const listeners = { active: 0 };
  f.on = (event, callback) => {
    const stop = on(event, callback);
    if (event !== "datafile_set") return stop;
    listeners.active++;
    let stopped = false;
    return () => {
      assert.equal(stopped, false, "a listener stopped more than once");
      stopped = true;
      listeners.active--;
      stop();
    };
  };
  return { f, listeners };
}

async function main() {
  for (const strict of [false, true]) {
    const { f, listeners } = instance();
    let renders = 0;
    let view;
    function Form({ username }) {
      assert.ok(++renders <= 40, "hooks failed to settle");
      const signUp = useSchema("signUp");
      const field = useValidation(signUp.field("username"), username);
      const coupon = useValidation(useSchema("coupon"), "ABCD1234");
      return React.createElement(
        "output",
        null,
        JSON.stringify({
          minLength: signUp.field("username").constraints.minLength,
          field: (field.issues || []).map((issue) => issue.code),
          coupon: (coupon.issues || []).length,
          valid: signUp.isValid({ username }),
        }),
      );
    }
    function tree(username) {
      const content = React.createElement(
        FeaturevisorProvider,
        { instance: f },
        React.createElement(Form, { username }),
      );
      return strict ? React.createElement(React.StrictMode, null, content) : content;
    }
    const shown = () => JSON.parse(view.toJSON().children[0]);

    try {
      renderer.act(() => {
        view = renderer.create(tree("fah"));
      });
      assert.deepEqual(shown(), { minLength: 3, field: [], coupon: 0, valid: true });
      assert.ok(listeners.active > 0, "the hooks listen for datafiles");

      // A datafile that changes the schema renders the form again with its rules.
      renderer.act(() => {
        f.setDatafile(datafile(5));
      });
      assert.deepEqual(shown(), { minLength: 5, field: ["minLength"], coupon: 0, valid: false });
      renderer.act(() => {
        view.update(tree("fahad"));
      });
      assert.deepEqual(shown(), { minLength: 5, field: [], coupon: 0, valid: true });

      renderer.act(() => {
        view.unmount();
      });
      view = undefined;
      await Promise.resolve();
      assert.equal(listeners.active, 0, "unmount must release every datafile listener");
      console.log(
        `@featurevisor/schemas-react on React ${React.version} passed (StrictMode=${strict}, ${renders} renders)`,
      );
    } finally {
      if (view) {
        renderer.act(() => {
          view.unmount();
        });
      }
      f.close();
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
