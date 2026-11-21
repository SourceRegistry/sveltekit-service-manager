import { describe, it, expect, expectTypeOf, afterEach } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    serviceManager,
    discoverServices,
    extractServiceName,
    renderServiceTypes,
    VIRTUAL_MODULE_ID
} from "../src/lib/vite/index.js";

const dirs: string[] = [];
const tempProject = async (files: Record<string, string>) => {
    const root = await mkdtemp(join(tmpdir(), "ssm-vite-"));
    dirs.push(root);
    for (const [file, content] of Object.entries(files)) {
        await mkdir(join(root, file, ".."), { recursive: true });
        await writeFile(join(root, file), content);
    }
    return root;
};

afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** Run the plugin's hooks like Vite would. */
const runBuildStart = async (root: string, options?: Parameters<typeof serviceManager>[0]) => {
    const plugin = serviceManager(options) as any;
    const warnings: string[] = [];
    plugin.configResolved({ root });
    await plugin.buildStart.call({ warn: (m: string) => warnings.push(m) });
    return { plugin, warnings };
};

describe("vite plugin", () => {
    it("extracts literal service names", () => {
        expect(extractServiceName(`const s = defineService({ name: 'users', route })`)).toBe("users");
        expect(extractServiceName(`const x = { name: "first" }; defineService({\n  name: "second" })`)).toBe("second");
        expect(extractServiceName(`export default { name: \`plain\` }`)).toBe("plain");
        expect(extractServiceName("defineService({ name: `svc-${id}` })")).toBeUndefined();
        expect(extractServiceName("defineService({ name })")).toBeUndefined();
    });

    it("discovers services with the default glob", async () => {
        const root = await tempProject({
            "src/lib/server/services/users.service.ts": "defineService({ name: 'users' })",
            "src/lib/server/services/nested/billing.service.js": "defineService({ name: 'billing' })",
            "src/lib/server/services/helper.ts": "defineService({ name: 'not-a-service-file' })"
        });

        const found = await discoverServices(root, ["src/lib/server/services/**/*.service.{ts,js}"]);
        expect(found).toEqual([
            { file: "src/lib/server/services/nested/billing.service.js", name: "billing" },
            { file: "src/lib/server/services/users.service.ts", name: "users" }
        ]);
    });

    it("renders an ambient App.Services declaration with relative imports", () => {
        const out = renderServiceTypes("/p/src/service-manager.d.ts", [
            { file: "src/lib/server/services/users.service.ts", name: "users" },
            { file: "src/lib/server/services/dupe.service.ts", name: "users" },
            { file: "src/lib/server/services/anon.service.ts" }
        ], "/p");
        expect(out).toContain(`"users": __ServiceManagerServiceOf<typeof import("./lib/server/services/users.service.js")>;`);
        expect(out).not.toContain("dupe.service");
        expect(out).not.toContain("anon.service");
        expect(out).toContain("declare module 'virtual:service-manager' {}");
        // must stay an ambient script: no top-level import/export
        expect(out).not.toMatch(/^\s*(import|export)\b/m);
    });

    it("writes the types file on buildStart and warns about unnamed services", async () => {
        const root = await tempProject({
            "src/lib/server/services/users.service.ts": "defineService({ name: 'users' })",
            "src/lib/server/services/dynamic.service.ts": "defineService({ name: computeName() })"
        });

        const { warnings } = await runBuildStart(root);
        const types = await readFile(join(root, "src/service-manager.d.ts"), "utf-8");

        expect(types).toContain(`"users": __ServiceManagerServiceOf<typeof import("./lib/server/services/users.service.js")>;`);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("dynamic.service.ts");
    });

    it("respects custom globs and types: false", async () => {
        const root = await tempProject({ "services/a.service.ts": "defineService({ name: 'a' })" });

        await runBuildStart(root, { services: "services/*.service.ts", types: "types/services.d.ts" });
        expect(await readFile(join(root, "types/services.d.ts"), "utf-8")).toContain(`"a": __ServiceManagerServiceOf<typeof import("../services/a.service.js")>;`);

        const root2 = await tempProject({ "services/a.service.ts": "defineService({ name: 'a' })" });
        await runBuildStart(root2, { services: "services/*.service.ts", types: false });
        await expect(readFile(join(root2, "src/service-manager.d.ts"), "utf-8")).rejects.toThrow();
    });

    it("serves a virtual module that eagerly globs the service files", () => {
        const plugin = serviceManager({ services: ["src/services/*.service.ts", "/other/**/*.service.ts"] }) as any;
        const resolved = plugin.resolveId(VIRTUAL_MODULE_ID);
        expect(resolved).toBe("\0virtual:service-manager");
        expect(plugin.resolveId("something-else")).toBeUndefined();
        expect(plugin.load(resolved)).toBe(
            `import.meta.glob(["/src/services/*.service.ts","/other/**/*.service.ts"], { eager: true });\n`
        );
    });

    it("generated types for this repo resolve to the real service type", () => {
        expectTypeOf<App.Services["ping"]["name"]>().toEqualTypeOf<"ping">();
    });
});
