// Tiny generation bootstrap. Prove the delegated owner before importing the watcher/supervisor
// module, then validate that module as part of the disposable control-plane generation.
import {
  projectLaunchOwnerTokenFromEnvironment,
  projectLaunchTargetFromEnvironment,
  verifyProjectLaunchDelegate,
} from "./project-launch.ts"

const target = projectLaunchTargetFromEnvironment(process.env)
const token = projectLaunchOwnerTokenFromEnvironment(process.env)
if (!target || !token) throw new Error("dev bootstrap is missing pinned project launch ownership")
verifyProjectLaunchDelegate(target, token)

// The server imports .sql files. nub.jsonc preloads their loader only for a nub started inside this
// checkout, and `frizz-dev` starts in the project it opens. NODE_OPTIONS hands the loader on to the
// processes the server starts: the transcript search reader imports the same files.
const sqlImports = new URL("../../../scripts/sql-imports.mjs", import.meta.url).href
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ""} --import=${sqlImports}`.trim()
await import(sqlImports)

const { runDevControlPlaneChild } = await import("./dev-supervisor.ts")
await runDevControlPlaneChild()
