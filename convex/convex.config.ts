import { defineApp } from "convex/server";
import { v } from "convex/values";
import auth from "@convex-dev/auth/convex.config";
import authGoogle from "@convex-dev/auth/components/google/convex.config";

// AUTH_GOOGLE_ID / AUTH_GOOGLE_SECRET are bound by reference. The deploy succeeds while they
// are unset (checked on dev); Google sign-in only works once both are set. Declaring them
// optional is refused by Convex because the component requires CLIENT_ID/CLIENT_SECRET.
const app = defineApp({
  env: {
    AUTH_GOOGLE_ID: v.string(),
    AUTH_GOOGLE_SECRET: v.string(),
  },
});

app.use(auth);
app.use(authGoogle, {
  httpPrefix: "/oauth/google",
  env: {
    CLIENT_ID: app.env.AUTH_GOOGLE_ID,
    CLIENT_SECRET: app.env.AUTH_GOOGLE_SECRET,
  },
});

export default app;
