import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  FILE_TEMPLATES,
  REMOTE_JSON_PROPERTY_KINDS,
  REMOTE_JSON_SCHEMA,
  SHELF_ROLES,
  STRUCTURAL_ROLES,
  WASM_ADAPTER_STATUSES,
  TEMPLATE_DIR,
  UI_BUILDER_POLICY_SCHEMA,
  validatePolicy,
} from "./ui-builder-policy.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const wellFormed = () => ({
  schema: UI_BUILDER_POLICY_SCHEMA,
  platform: "wear",
  platformLabel: "Wear",
  frame: {
    adapter: "frame/round-screen",
    geometry: {
      $comment: "written by ScreenScaffoldContentPaddingTest",
      contentPadding: [
        { screenDp: 192, horizontalDp: 10, verticalDp: 20 },
        { screenDp: 240, horizontalDp: 13, verticalDp: 24 },
      ],
    },
  },
  builtins: { "wear-m3/screen-scaffold": { role: "screen-root" } },
  menu: { groupOrder: ["Layout"] },
});

const codes = (policy) => validatePolicy(policy);

test("a well-formed policy has nothing to say about it", () => {
  assert.deepEqual(codes(wellFormed()), { errors: [], warnings: [] });
});

test("a Compose source adapter is a versioned, lowercase declaration", () => {
  const policy = wellFormed();
  policy.composeSourceExport = { adapter: "compose-material3", version: 1 };
  assert.deepEqual(codes(policy), { errors: [], warnings: [] });

  policy.composeSourceExport = { adapter: "Compose Material", version: 0 };
  const { errors } = codes(policy);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /composeSourceExport\.adapter/);
  assert.match(errors[1], /composeSourceExport\.version/);
});

test("the schema and the platform word are required, and the word is a word", () => {
  const { errors } = codes({ platform: "Wear OS" });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /no "schema"/);
  assert.match(errors[1], /lowercase word/);
});

test("a builtin must name a role the template engine knows", () => {
  const policy = wellFormed();
  policy.builtins = {
    "wear-m3/screen-scaffold": { role: "screen-root" },
    "wear-m3/mystery": { role: "carousel" },
    "wear-m3/nameless": {},
  };

  const { errors } = codes(policy);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /"wear-m3\/mystery" names role "carousel"/);
  assert.match(errors[1], /"wear-m3\/nameless" names no role/);
});

test("prose inside builtins is an error, because it is a parse failure and not a style point", () => {
  // The one place a `$comment` breaks the generator rather than the schema: `builtins` values are
  // typed, so a comment entry decodes as a builtin with no role and the whole file is refused.
  const policy = wellFormed();
  policy.builtins = { $comment: "the only components this file may declare", ...policy.builtins };

  const { errors } = codes(policy);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /parse failure/);
  assert.match(errors[0], /\$comment_builtins/);
});

test("templates and the declared strategy have to agree, and both directions are warnings", () => {
  // Warnings rather than errors: each does something coherent, just not what the author meant, and
  // a catalog in the middle of being authored should stay checkable.
  const declaredButUnused = wellFormed();
  declaredButUnused.code = { strategy: "record", templates: { list: "…" } };
  assert.equal(codes(declaredButUnused).errors.length, 0);
  assert.match(codes(declaredButUnused).warnings[0], /none of them is read/);

  const claimedButAbsent = wellFormed();
  claimedButAbsent.code = { strategy: "templates" };
  assert.match(codes(claimedButAbsent).warnings[0], /which is what "record" means/);
});

test("an unknown template role is an error, and the whole-file templates are not", () => {
  const policy = wellFormed();
  policy.code = {
    strategy: "templates",
    templates: { "screen-root": "…", previews: "…", file: "…", carousel: "…" },
  };

  const { errors } = codes(policy);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /"carousel"/);
});

test("padding rows must ascend, because a reader interpolates between adjacent ones", () => {
  const policy = wellFormed();
  policy.frame.geometry.contentPadding = [
    { screenDp: 240, horizontalDp: 13, verticalDp: 24 },
    { screenDp: 192, horizontalDp: 10, verticalDp: 20 },
  ];

  const { errors } = codes(policy);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /ascending screenDp order/);
});

test("a geometry block with no provenance note is warned about", () => {
  // The block exists because the numbers are measured rather than authored. Saying which test
  // measures them is the whole defence against somebody editing them by hand later.
  const policy = wellFormed();
  delete policy.frame.geometry.$comment;

  const { warnings } = codes(policy);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /measured, not authored/);
});

test("a preview surface must say how honest it is, and why when it is not the product", () => {
  const policy = wellFormed();
  policy.previewSurfaces = {
    native: { fidelity: "authoritative", backend: "android" },
    wasm: { fidelity: "approximate" },
    silent: {},
  };

  const { errors } = codes(policy);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /wasm is approximate but gives no reason/);
  assert.match(errors[1], /silent declares no fidelity/);
});

test("a builtin slot's role is the same closed set as the builtin's own", () => {
  const policy = wellFormed();
  policy.builtins["wear-m3/screen-scaffold"].slots = {
    content: { role: "list" },
    grid: { role: "grid" },
    untyped: { acceptedTraits: ["Action"] },
  };

  const { errors } = codes(policy);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /slot "grid" names role "grid"/);
});

test("a component id prefix must end in a slash", () => {
  const policy = wellFormed();
  policy.componentIdPrefix = "m3";

  assert.match(codes(policy).errors[0], /must end in "\/"/);
});

test("the role vocabulary matches the Kotlin the generator actually reads", async () => {
  // Two lists in two languages, and the contract is that a catalog validated here is a catalog the
  // generator accepts. Pinned rather than trusted: they are edited months apart.
  const kotlin = await readFile(
    join(here, "../../screen/generator/src/commonMain/kotlin/ee/schimke/composeai/discovery/UiBuilderPolicy.kt"),
    "utf8",
  );
  const declared = kotlin
    .slice(kotlin.indexOf("UI_BUILDER_STRUCTURAL_ROLES"))
    .match(/setOf\(([^)]*)\)/)[1]
    .split(",")
    .map((entry) => entry.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);

  assert.deepEqual(declared, STRUCTURAL_ROLES);
  // `previews` and `file` are whole-file templates, not node roles, so they are legal template keys
  // and illegal builtin roles. The generator draws the same line; this states it once more where a
  // reader of the validator will see it.
  assert.deepEqual(FILE_TEMPLATES, ["previews", "file"]);
  for (const name of FILE_TEMPLATES) assert.ok(!STRUCTURAL_ROLES.includes(name));
});

test("the shelf role and the structural role are checked as the two vocabularies they are", () => {
  // They are spelled `role` and `shelfRole` in one declaration and neither word is the other's:
  // `container` is a template, `Container` is a shape on a shelf. Crossing them is the mistake the
  // two-vocabulary design makes easy, so each must reject the other's words.
  const crossed = wellFormed();
  crossed.builtins = {
    "compose-foundation/box": { role: "container", shelfRole: "list" },
    "compose-foundation/column": { role: "Container", shelfRole: "Container" },
  };

  const { errors } = codes(crossed);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /"compose-foundation\/box" names shelfRole "list"/);
  assert.match(errors[1], /"compose-foundation\/column" names role "Container"/);

  // And a builtin stating neither is not an error: absent asks the consumer to derive it, which is
  // what every builtin published before the field did.
  const derived = wellFormed();
  derived.builtins = { "compose-foundation/box": { role: "container" } };
  assert.deepEqual(codes(derived).errors, []);

  for (const shelfRole of SHELF_ROLES) {
    const stated = wellFormed();
    stated.builtins = { "compose-foundation/box": { role: "container", shelfRole } };
    assert.deepEqual(codes(stated).errors, [], shelfRole);
  }
});

test("a container is a role the engine knows, and a box is what it is for", () => {
  // The catalogs this role was grown for, named: three components whose only honest structural
  // role was `list` until there was a seventh word.
  assert.ok(STRUCTURAL_ROLES.includes("container"));
  const foundation = wellFormed();
  foundation.builtins = {
    "compose-foundation/box": { role: "container" },
    "compose-foundation/column": { role: "container" },
    "compose-foundation/row": { role: "container" },
  };
  assert.deepEqual(codes(foundation).errors, []);
});

test("the blocks a builtin states about its lanes have to be readable", () => {
  // Each of these is a field a consumer reads INSTEAD of deriving one, so a malformed block is
  // worse than an absent one: the consumer stops falling back and publishes the broken answer.
  const wasm = wellFormed();
  wasm.builtins = {
    "compose-foundation/box": { role: "container", wasm: { adapterStatus: "soon" } },
  };
  assert.match(codes(wasm).errors[0], /wasm.adapterStatus "soon"/);

  for (const adapterStatus of WASM_ADAPTER_STATUSES) {
    const stated = wellFormed();
    stated.builtins = {
      "compose-foundation/box": { role: "container", wasm: { adapterStatus, notes: "Planned." } },
    };
    assert.deepEqual(codes(stated).errors, [], adapterStatus);
  }

  // An empty symbol is a warning, not an error: the packaged vocabulary publishes exactly that for
  // `layout/for-each`, and a catalog republishing those declarations faithfully must not be
  // refused for copying them.
  const code = wellFormed();
  code.builtins = {
    "compose-foundation/for-each": { role: "list", code: { symbol: "", imports: [] } },
  };
  const codeResult = codes(code);
  assert.deepEqual(codeResult.errors, []);
  assert.match(codeResult.warnings[0], /"code" block with an empty symbol/);

  // A block that states neither half is a block that says nothing, and its presence is read as an
  // answer.
  const bare = wellFormed();
  bare.builtins = { "compose-foundation/box": { role: "container", code: { imports: ["x"] } } };
  assert.match(codes(bare).errors[0], /"code" block with no symbol/);

  const svg = wellFormed();
  svg.builtins = { "compose-foundation/box": { role: "container", svg: { status: "verified" } } };
  assert.match(codes(svg).errors[0], /"svg" block with no fallback/);

  const whole = wellFormed();
  whole.builtins = {
    "compose-foundation/box": {
      role: "container",
      shelfRole: "Container",
      wasm: { platformSupported: true, adapterStatus: "planned" },
      code: { symbol: "Box", imports: ["androidx.compose.foundation.layout.Box"] },
      svg: { status: "verified", fallback: "none", blocksExport: false },
      unrolled: { layout: "wrap", cellWidthDp: 190, spacingDp: 4 },
      slots: { children: { ordered: true, acceptedTraits: ["AnyContent"] } },
    },
  };
  assert.deepEqual(codes(whole), { errors: [], warnings: [] });
});

test("a slot says whether its children's order means anything", () => {
  // Six of the packaged vocabulary's fifteen slots are unordered, and a consumer with no field to
  // read composed all fifteen as ordered.
  for (const ordered of [true, false]) {
    const stated = wellFormed();
    stated.builtins = {
      "compose-foundation/box": { role: "container", slots: { children: { ordered } } },
    };
    assert.deepEqual(codes(stated).errors, [], String(ordered));
  }
});

test("every typed field inside a builtin's blocks is swept, not just the ones read for meaning", () => {
  // The children of `wasm`, `code`, `svg` and `unrolled` are TYPED in the reader, so a wrong type
  // there does not decode — the discovery task refuses the whole file and withdraws
  // `ui-builder.json`, after a ninety-minute render, for something a build-free pre-flight can see
  // instantly. The checks that read these blocks for MEANING look at three fields; enumerating only
  // those is the same "covers most of them" this sweep already exists to replace.
  const cases = [
    [{ wasm: { notes: 7 } }, /"wasm.notes" of 7; the reader decodes it as a string/],
    [{ wasm: "supported" }, /"wasm" of "supported"; the reader decodes it as an object/],
    [
      { code: { symbol: "Box", imports: "androidx.compose.foundation.layout.Box" } },
      /"code.imports" of "androidx[^"]*"; the reader decodes it as a list of strings/,
    ],
    [{ code: { symbol: "Box", imports: [7] } }, /"code.imports" of \[7\]/],
    [{ code: { symbol: 7 } }, /"code.symbol" of 7; the reader decodes it as a string/],
    [
      { svg: { status: "verified", fallback: "none", blocksExport: "no" } },
      /"svg.blocksExport" of "no"; the reader decodes it as a boolean/,
    ],
    [{ unrolled: "wrap" }, /"unrolled" of "wrap"; the reader decodes it as an object/],
    [{ unrolled: { layout: 7 } }, /"unrolled.layout" of 7; the reader decodes it as a string/],
    [
      { slots: { children: { ordered: "yes" } } },
      /slot "children" has an "ordered" of "yes"; the reader decodes it as a boolean/,
    ],
  ];
  for (const [fields, expected] of cases) {
    const policy = wellFormed();
    policy.builtins = { "compose-foundation/box": { role: "container", ...fields } };
    const { errors } = codes(policy);
    assert.ok(
      errors.some((error) => expected.test(error)),
      `${JSON.stringify(fields)} produced ${JSON.stringify(errors)}`,
    );
  }

  // `wasm.platformSupported` is deliberately unchecked: the reader holds it as a raw JSON element,
  // so every shape decodes and there is nothing to be wrong about.
  for (const platformSupported of [true, "partly", { android: true }]) {
    const policy = wellFormed();
    policy.builtins = {
      "compose-foundation/box": { role: "container", wasm: { platformSupported } },
    };
    assert.deepEqual(codes(policy).errors, [], JSON.stringify(platformSupported));
  }

  // The mock's dimensions are unchecked for the same reason: a `JsonElement` in the reader, where a
  // number and a spelling are both carried, and only the builder that resolves them can object.
  for (const cellWidthDp of [190, "190.dp", { dp: 190 }]) {
    const policy = wellFormed();
    policy.builtins = {
      "compose-foundation/box": { role: "container", unrolled: { layout: "wrap", cellWidthDp } },
    };
    assert.deepEqual(codes(policy).errors, [], JSON.stringify(cellWidthDp));
  }
});

test("the sweep covers a record component's unrolled mock too", () => {
  // The same declaration reaches the same reader field from either map, so a `layout` written as a
  // number costs the whole file whichever one a catalog chose — and `components` was the map the
  // sweep was not looking at.
  const bad = wellFormed();
  bad.components = {
    "m3/lazy-column": { record: ":catalog/LazyColumnKt.LazyColumn", unrolled: { layout: 7 } },
  };
  const only = codes(bad).errors;
  assert.equal(only.length, 1, JSON.stringify(only));
  assert.match(only[0], /component "m3\/lazy-column" has an "unrolled\.layout" of 7/);

  // And a lossless dimension is legal, exactly as it is on a builtin: the schema allows the
  // spelling and the reader carries it.
  const ok = wellFormed();
  ok.components = {
    "m3/lazy-column": {
      record: ":catalog/LazyColumnKt.LazyColumn",
      unrolled: { layout: "stack", cellWidthDp: "190.dp" },
    },
  };
  assert.deepEqual(codes(ok).errors, []);
});

test("a record component states its shelf role as a builtin does", () => {
  // Slot presence cannot say Scaffold, so `NavigationSuiteScaffold` derived as a Container.
  const scaffold = (shelfRole) => {
    const policy = wellFormed();
    policy.components = {
      "m3/navigation-suite-scaffold": {
        record: ":catalog/NavigationSuiteScaffoldKt.NavigationSuiteScaffold",
        ...(shelfRole === undefined ? {} : { shelfRole }),
      },
    };
    return codes(policy).errors;
  };
  assert.deepEqual(scaffold(undefined), []);
  for (const shelfRole of SHELF_ROLES) assert.deepEqual(scaffold(shelfRole), [], shelfRole);
  const wrong = scaffold("scaffold");
  assert.equal(wrong.length, 1, JSON.stringify(wrong));
  assert.match(wrong[0], /component "m3\/navigation-suite-scaffold" names shelfRole "scaffold"/);
});

test("a templates path outside ui-builder is an error, not a shrug", async () => {
  // The pre-flight exists to catch a typo before a twenty-minute render. `UiBuilderTemplateLookup`
  // silently DROPS a path outside `ui-builder/` — that tree is what the publishing tasks declare as
  // an input — so a validator that accepted one reported "fine" about the exact case it exists to
  // catch, and the published catalog then named a template nothing carries.
  const outside = wellFormed();
  outside.templates = ["designs/wear-list.json"];
  const errors = validatePolicy(outside).errors;
  assert.equal(errors.length, 1);
  assert.match(errors[0], /is not a file under ui-builder\//);

  const inside = wellFormed();
  inside.templates = [`${TEMPLATE_DIR}/designs/wear-list.json`];
  assert.deepEqual(validatePolicy(inside).errors, []);

  // The directory itself is not a design. The lookup requires a FILE, so a bare `ui-builder` can
  // never resolve — exempting it here let the pre-flight pass a catalog naming a template nothing
  // could carry, which is the failure the rule exists to catch let through by its own exception.
  for (const bare of [TEMPLATE_DIR, `${TEMPLATE_DIR}/`]) {
    const directory = wellFormed();
    directory.templates = [bare];
    assert.equal(validatePolicy(directory).errors.length, 1, bare);
  }

  // The rules the runtime enforces and the rules this states have to be the same set, so the
  // constant is read from the Kotlin rather than written twice.
  const lookup = await readFile(
    join(here, "../../gradle-plugin/src/main/kotlin/ee/schimke/composeai/plugin/UiBuilderTemplateLookup.kt"),
    "utf8",
  );
  assert.match(lookup, new RegExp(`UI_BUILDER_DIR: String = "${TEMPLATE_DIR}"`));
});

test("a scalar code.imports is an error, not a shrug", async () => {
  // Gradle decodes `UiBuilderCode.imports` as a `List<String>`, so the scalar form throws and
  // discovery drops the WHOLE policy — after the render. A build-free check that misses the shapes
  // the build refuses is a check for the shapes nobody gets wrong.
  const scalar = wellFormed();
  scalar.code = { strategy: "record", imports: "androidx.compose.foundation.layout.Column" };
  const errors = validatePolicy(scalar).errors;
  assert.equal(errors.length, 1);
  assert.match(errors[0], /"code.imports" is a list/);

  const nonString = wellFormed();
  nonString.code = { strategy: "record", imports: ["ok", 7] };
  assert.equal(validatePolicy(nonString).errors.length, 1);

  const listed = wellFormed();
  listed.code = { strategy: "record", imports: ["androidx.compose.foundation.layout.Column"] };
  assert.deepEqual(validatePolicy(listed).errors, []);
});

test("every field the reader types is checked, not one per round", async () => {
  // The test above this one is the same finding for `code.imports`; `menu.groupOrder` was the next.
  // Both are the same failure — a shape the Kotlin reader cannot deserialize takes the whole policy
  // down after the render — so the fields are swept together rather than ruled one at a time. This
  // case is the sweep's inventory: if a typed field is added to `UiBuilderPolicyFile` and not
  // registered, this is what should have caught it.
  const scalarOrder = wellFormed();
  scalarOrder.menu = { groupOrder: "Components" };
  const errors = validatePolicy(scalarOrder).errors;
  assert.equal(errors.length, 1);
  assert.match(errors[0], /"menu.groupOrder" is "Components"; it is a list of group names/);

  const notAMenu = wellFormed();
  notAMenu.menu = ["Components"];
  assert.equal(validatePolicy(notAMenu).errors.length, 1);

  const badEntry = wellFormed();
  badEntry.menu = { groupOrder: ["Components", 7] };
  assert.equal(validatePolicy(badEntry).errors.length, 1);

  // Every remaining typed field, each on its own, so a missing registration fails here by name
  // rather than by a count that another rule could happen to satisfy.
  for (const [field, value] of [
    ["catalogId", 7],
    ["platformLabel", ["Wear"]],
    ["$comment", 3],
  ]) {
    const policy = wellFormed();
    policy[field] = value;
    const only = validatePolicy(policy).errors;
    assert.equal(only.length, 1, `${field} is unchecked`);
    assert.match(only[0], new RegExp(`the reader decodes it as a string`));
  }

  const language = wellFormed();
  language.code = { strategy: "record", language: 7 };
  assert.equal(validatePolicy(language).errors.length, 1, "code.language is unchecked");

  for (const field of ["displayName", "group", "canvas"]) {
    const policy = wellFormed();
    policy.builtins = { "wear-m3/screen": { role: STRUCTURAL_ROLES[0], [field]: 7 } };
    const only = validatePolicy(policy).errors;
    assert.equal(only.length, 1, `builtin ${field} is unchecked`);
    assert.match(only[0], new RegExp(`has a "${field}"`));
  }

  // And the well-formed shapes still pass, so the sweep did not start rejecting what it types.
  const ordered = wellFormed();
  ordered.menu = { groupOrder: ["Components", "Layout"] };
  ordered.catalogId = "wear-m3";
  assert.deepEqual(validatePolicy(ordered).errors, []);
});

test("the sweep covers non-string typed fields too", async () => {
  // The sweep above shipped enumerating STRING fields and handling `menu` beside them, which left
  // `builtins.<id>.properties` — a `List<JsonElement>` — unchecked. A sweep that claims to cover
  // every typed field and covers one kind of type is the thing it was written to replace, so this
  // case is derived from the model's declarations rather than from the fields anyone remembered.
  const scalar = wellFormed();
  scalar.builtins = { "wear-m3/screen": { role: STRUCTURAL_ROLES[0], properties: "size" } };
  const errors = validatePolicy(scalar).errors;
  assert.equal(errors.length, 1);
  assert.match(errors[0], /"properties"/);

  const object = wellFormed();
  object.builtins = { "wear-m3/screen": { role: STRUCTURAL_ROLES[0], properties: { size: 1 } } };
  assert.equal(validatePolicy(object).errors.length, 1);

  const listed = wellFormed();
  listed.builtins = { "wear-m3/screen": { role: STRUCTURAL_ROLES[0], properties: [{ name: "size" }] } };
  assert.deepEqual(validatePolicy(listed).errors, []);

  const absent = wellFormed();
  absent.builtins = { "wear-m3/screen": { role: STRUCTURAL_ROLES[0] } };
  assert.deepEqual(validatePolicy(absent).errors, []);
});

test("a template entry may be an object carrying the chooser's copy, held to the same path rules", () => {
  const policy = wellFormed();
  policy.templates = [
    `${TEMPLATE_DIR}/designs/wear-screen.json`,
    {
      id: "wear-list",
      path: `${TEMPLATE_DIR}/designs/wear-list.json`,
      label: "Activity list",
      supportingText: "Six title cards under a list header.",
      default: true,
      order: 2,
    },
  ];
  policy.newDesign = {
    label: "Wear app",
    order: 2,
    description: "Screens for a watch",
    primary: false,
    device: "watch",
  };
  assert.deepEqual(validatePolicy(policy).errors, []);

  const outside = wellFormed();
  outside.templates = [{ path: "designs/wear-list.json", label: "Activity list" }];
  assert.match(validatePolicy(outside).errors.join("\n"), /is not a file under ui-builder\//);

  const noPath = wellFormed();
  noPath.templates = [{ label: "Activity list" }];
  assert.match(validatePolicy(noPath).errors.join("\n"), /which is not a path/);
});

test("template ids are unique and at most one template is the default", () => {
  const twice = wellFormed();
  // The bare path's id is its file name, so the object naming `wear-list` collides with it.
  twice.templates = [
    `${TEMPLATE_DIR}/designs/wear-list.json`,
    { id: "wear-list", path: `${TEMPLATE_DIR}/designs/other.json` },
  ];
  assert.match(validatePolicy(twice).errors.join("\n"), /names the template id "wear-list" twice/);

  const defaults = wellFormed();
  defaults.templates = [
    { path: `${TEMPLATE_DIR}/designs/a.json`, default: true },
    { path: `${TEMPLATE_DIR}/designs/b.json`, default: true },
  ];
  assert.match(validatePolicy(defaults).errors.join("\n"), /marks 2 templates as the default/);
});

test("a host-shape footprint is for a size the frame declares, once per shape and size", () => {
  const policy = wellFormed();
  policy.frame = {
    adapter: "frame/widget-host",
    geometry: {
      $comment: "written by WearWidgetHostGeometryTest",
      sizesDp: [
        { widthDp: 216, heightDp: 76, label: "small" },
        { widthDp: 216, heightDp: 124, label: "large" },
      ],
      hostShapes: [
        { shape: "round", size: "small", contentWidthDp: 168, contentHeightDp: 60, horizontalPaddingDp: 24, verticalPaddingDp: 8, cornerRadiusDp: 999 },
        { shape: "round", size: "large", contentWidthDp: 176, contentHeightDp: 100, horizontalPaddingDp: 20, verticalPaddingDp: 12, cornerRadiusDp: 999 },
      ],
    },
  };
  assert.deepEqual(validatePolicy(policy).errors, []);

  policy.frame.geometry.hostShapes.push({ shape: "round", size: "small", contentWidthDp: 1, contentHeightDp: 1 });
  policy.frame.geometry.hostShapes.push({ shape: "squircle", size: "medium", contentWidthDp: 1, contentHeightDp: 1 });
  const errors = validatePolicy(policy).errors.join("\n");
  assert.match(errors, /two rows for round\/small/);
  assert.match(errors, /names the size "medium", which no "sizesDp" entry is labelled/);
});

test("frame previews name hosts a builder can draw", () => {
  const policy = wellFormed();
  policy.frame.previews = [
    { kind: "wear-widget", size: "small", shape: "round" },
    { kind: "wear-widget", size: "large", shape: "squircle", label: "Squircle · Large" },
    { kind: "launcher-resizable" },
    { kind: "frame", widthDp: 360, label: "Phone" },
    { kind: "frame", widthDp: 480, heightDp: 240 },
  ];
  assert.deepEqual(validatePolicy(policy), { errors: [], warnings: [] });

  policy.frame.previews = [
    { kind: "wear-widget", size: "huge", shape: "oval" },
    { kind: "frame" },
    { kind: "frame", widthDp: 360, heightDp: 0 },
    { kind: "hologram" },
    { kind: "launcher-resizable", label: 7 },
    "phone",
  ];
  const errors = validatePolicy(policy).errors.join("\n");
  assert.match(errors, /entry 0 \(wear-widget\) has "size" "huge"/);
  assert.match(errors, /entry 0 \(wear-widget\) has "shape" "oval"/);
  assert.match(errors, /entry 1 \(frame\) has no positive integer "widthDp"/);
  assert.match(errors, /entry 2 \(frame\) has a "heightDp" that is not a positive integer/);
  assert.match(errors, /entry 3 has "kind" "hologram"/);
  assert.match(errors, /entry 4 has a non-string or empty "label"/);
  assert.match(errors, /entry 5 is an object/);

  policy.frame.previews = { kind: "frame" };
  assert.match(validatePolicy(policy).errors.join("\n"), /"frame.previews" is a list/);
});

test("the chooser's fields are typed in the pre-flight, as the reader decoding them expects", () => {
  const policy = wellFormed();
  policy.newDesign = { label: 7, order: 1.5, description: ["x"], primary: "yes", device: "Smart Home" };
  policy.templates = [
    { path: `${TEMPLATE_DIR}/designs/a.json`, default: "yes", order: 1.5, label: 7 },
  ];
  const errors = validatePolicy(policy).errors.join("\n");
  assert.match(errors, /"newDesign.label" is a string/);
  assert.match(errors, /"newDesign.order" is an integer/);
  assert.match(errors, /"newDesign.description" is a string/);
  assert.match(errors, /"newDesign.primary" is a boolean/);
  assert.match(errors, /"newDesign.device" is a lowercase word/);
  assert.match(errors, /non-boolean "default"/);
  assert.match(errors, /non-integer "order"/);
  assert.match(errors, /non-string "label"/);

  const notObject = wellFormed();
  notObject.newDesign = "x";
  assert.match(validatePolicy(notObject).errors.join("\n"), /"newDesign" is an object/);
});

test("a footprint states every measure, and the sizes it names are labelled once", () => {
  const policy = wellFormed();
  policy.frame = {
    adapter: "frame/widget-host",
    geometry: {
      $comment: "written by WearWidgetHostGeometryTest",
      sizesDp: [
        { widthDp: 216, heightDp: 76, label: "small" },
        { widthDp: 216, heightDp: 124, label: "small" },
      ],
      hostShapes: [{ shape: "round", size: "small", contentWidthDp: 200, contentHeightDp: 60 }],
    },
  };
  const errors = validatePolicy(policy).errors.join("\n");
  assert.match(errors, /labels two sizes alike/);
  assert.match(errors, /round\/small has no numeric "horizontalPaddingDp"/);
  assert.match(errors, /round\/small has no numeric "cornerRadiusDp"/);

  policy.frame.geometry.hostShapes[0].label = 7;
  assert.match(validatePolicy(policy).errors.join("\n"), /round\/small has a non-string "label"/);
});

test("design tokens: a colour on the theme host and a ranged number on every node validate", () => {
  const policy = {
    ...wellFormed(),
    designTokens: {
      tokens: [
        {
          id: "color.primary",
          label: "Primary",
          kind: "color",
          default: null,
          theme: [{ component: "wear-m3/screen-scaffold", property: "themePrimaryColor" }],
        },
        {
          id: "space.list",
          label: "List spacing",
          kind: "number",
          default: null,
          minimum: 0,
          maximum: 24,
          components: [{ component: "layout/column", property: "verticalSpacingDp" }],
        },
      ],
    },
  };
  assert.deepEqual(codes(policy), { errors: [], warnings: [] });
});

test("design tokens: what the Theme panel would silently skip is an error here", () => {
  const { errors } = codes({
    ...wellFormed(),
    designTokens: {
      tokens: [
        { id: "space.list", label: "List", kind: "number", minimum: 24, maximum: 0, components: [] },
        { id: "space.list", label: "Again", kind: "color", theme: [{ component: "x" }] },
        { label: "No id", kind: "size", components: [{ component: "a", property: "b" }] },
      ],
    },
  });
  assert.ok(errors.some((e) => e.includes('"space.list" binds no property')), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes("minimum 24 not below maximum 0")), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes("declared twice")), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes('"theme[0]" is {component, property}')), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes("designTokens.tokens[2].id")), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes('kind "size"')), errors.join("\n"));
});

test("design tokens: not an object with a tokens list is refused", () => {
  assert.ok(codes({ ...wellFormed(), designTokens: [] }).errors.some((e) => e.includes('"designTokens" is an object')));
});

test("remote json: a well-formed recipe book is accepted", () => {
  const policy = {
    ...wellFormed(),
    remoteJson: {
      schema: "compose-ui-builder-remote-json-recipes/v1",
      colors: { primary: { name: "USER:WearM3.primary", value: "#FFE9DDFF" } },
      recipes: {
        "remote-m3/remote-card": { component: "column", properties: { click: "string" }, body: { column: {} } },
      },
    },
  };
  assert.deepEqual(codes(policy), { errors: [], warnings: [] });
});

test("remote json: a book the builder would refuse is an error", () => {
  const { errors } = codes({
    ...wellFormed(),
    remoteJson: {
      schema: "v0",
      colors: { primary: { value: "#FFE9DDFF" } },
      recipes: { "remote-m3/remote-card": { component: "column" }, "remote-m3/remote-text": { properties: { text: 1 }, body: {} } },
    },
  });
  assert.ok(errors.some((e) => e.includes('"remoteJson.schema"')), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes('"remoteJson.colors.primary"')), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes('"remoteJson.recipes.remote-m3/remote-card" has no "body"')), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes("properties.text")), errors.join("\n"));
  assert.ok(codes({ ...wellFormed(), remoteJson: [] }).errors.some((e) => e.includes('"remoteJson" is an object')));
});

test("remote json: every property kind the builder's recipe book reads is accepted", () => {
  assert.deepEqual(REMOTE_JSON_PROPERTY_KINDS, ["string", "enum", "int", "float", "bool", "color"]);
  const properties = Object.fromEntries(REMOTE_JSON_PROPERTY_KINDS.map((kind) => [`p_${kind}`, kind]));
  const policy = {
    ...wellFormed(),
    remoteJson: {
      schema: REMOTE_JSON_SCHEMA,
      recipes: {
        "ha-cards/bar-meter": { properties: { value: "float", color: "color", label: "string" }, body: { box: {} } },
        "ha-cards/every-kind": { properties, body: { box: {} } },
      },
    },
  };
  assert.deepEqual(codes(policy), { errors: [], warnings: [] });
});

test("remote json: a colour that is not #AARRGGBB, or a kind the builder does not know, is an error", () => {
  const { errors } = codes({
    ...wellFormed(),
    remoteJson: {
      schema: REMOTE_JSON_SCHEMA,
      colors: { primary: { name: "USER:primary", value: "not a color" }, surface: { name: "USER:surface", value: "#FFFFFF" } },
      recipes: { "remote-m3/remote-switch-button": { properties: { enabled: "boolean" }, body: {} } },
    },
  });
  assert.ok(errors.some((e) => e.includes('"remoteJson.colors.primary.value"')), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes('"remoteJson.colors.surface.value"')), errors.join("\n"));
  assert.ok(errors.some((e) => e.includes("properties.enabled") && e.includes('"boolean"')), errors.join("\n"));
});
