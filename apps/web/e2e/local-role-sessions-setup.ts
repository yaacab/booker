import { execFileSync } from "node:child_process";
import path from "node:path";

export default async function setup() {
 // Parent config already requires the fresh private loopback SQLite fixture.
 // Use the ordinary, existing seed. Its stdout contains fixture credentials,
 // so suppress it and do not mint or cache any tokens in setup.
 const directory = process.env.BOOKER_ROLE_SESSION_PROOF_DIR ?? "";
 if (process.env.BOOKER_LOCAL_ROLE_SESSION_PROOF!=="1" ||
     process.env.BOOKER_RUNTIME_ENV!=="test" ||
     process.env.BOOKER_DATABASE_URL!==`sqlite:///${directory}/app.sqlite`) {
   throw new Error("Local session seed denied");
 }
 const apiDir=path.resolve(__dirname,"../../api");
 const python=path.resolve(apiDir,".venv/bin/python");
 try { execFileSync(python,["-m","booker_api.seed"],{cwd:apiDir,stdio:"ignore",env:process.env}); }
 catch { throw new Error("Synthetic local seed failed"); }
}
