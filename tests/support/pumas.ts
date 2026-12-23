import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const FAKE_PUMAS_RPC: string = fileURLToPath(new URL("./fake-pumas-rpc.mjs", import.meta.url));

export const GENERATIONS = {
  "pumas-instance-generation": "2026-12-23T16:23:12.151101532+00:00",
  "pumas-service-generation": "3ebddfc8-8e2e-42fd-8569-619028e6184b",
};

/** Writes what the fake `pumas-rpc` answers, in the shapes version 0.9.0 gives, and returns the file. */
export function describePumas(directory: string, origin: string, version = "0.9.0", roots = ["/library"]) {
  const description = {
    advertisement_schema_version: 1,
    service_generation: GENERATIONS["pumas-service-generation"],
    instance: { generation: GENERATIONS["pumas-instance-generation"], pumas_version: version },
    endpoint: origin,
    build_info: {
      package_version: version,
      schemas: [{ name: "pumas.http-admission-fence", version: 1 }],
    },
  };
  const file = join(directory, "pumas.json");
  const answers = {
    libraries: [
      { registry_library_id: "0", library_root: "/closed", owner: null },
      ...roots.map((library_root) => ({ library_root, owner: { status: "ready" } })),
    ],
    describe: Object.fromEntries(roots.map((root) => [root, description])),
  };
  writeFileSync(file, JSON.stringify(answers));
  return file;
}

/** An entry of Pumas's `/v1/models`. */
export const pumasModel = (id: string, more: object = {}) => ({
  id,
  object: "model",
  owned_by: "pumas",
  engine: { name: "vLLM", version: "v0.35.0+cuda" },
  capabilities: ["chat"],
  context_length: 32_768,
  ...more,
});
