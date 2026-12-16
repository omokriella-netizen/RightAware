// supabase/functions/synthesize-indigenous-speech/index.ts

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { createSynthesizeHandler } from "./handler.ts";

declare const EdgeRuntime: { waitUntil: (promise: Promise<unknown>) => void } | undefined;

const handler = createSynthesizeHandler({
  createClient: (url, serviceKey) => createClient(url, serviceKey),
  getEnv: (key) => Deno.env.get(key),
  waitUntil: (p) => {
    if (typeof EdgeRuntime !== "undefined" && typeof EdgeRuntime.waitUntil === "function") {
      EdgeRuntime.waitUntil(p);
    }
  },
});

serve(handler);
