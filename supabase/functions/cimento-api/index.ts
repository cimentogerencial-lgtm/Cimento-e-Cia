// Adaptador opcional para clientes que ainda usam o endereço da Edge Function.
import express from "npm:express@5.3.0";
import { createApiRouter } from "../../../backend/api/router.mjs";

const app = express();
app.disable("x-powered-by");
app.use(
  "/cimento-api",
  createApiRouter(express, {
    SUPABASE_URL: Deno.env.get("SUPABASE_URL"),
    SUPABASE_PUBLISHABLE_KEY:
      Deno.env.get("SUPABASE_PUBLISHABLE_KEY") || Deno.env.get("SUPABASE_ANON_KEY"),
    ALLOWED_ORIGIN: Deno.env.get("ALLOWED_ORIGIN") || "*",
  }),
);
app.listen(8000);
