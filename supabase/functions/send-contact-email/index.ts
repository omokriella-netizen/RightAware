// supabase/functions/send-contact-email/index.ts

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createSendContactEmailHandler } from "./handler.ts";

const handler = createSendContactEmailHandler({
  getEnv: (key) => Deno.env.get(key),
});

serve(handler);
