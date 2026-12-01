"use client";

import { useActionState } from "react";
import { login } from "./actions";

export default function LoginPage() {
  const [state, action, pending] = useActionState(login, undefined);
  return (
    <div className="login-wrap">
      <form action={action} className="card login-card">
        <h1>Sign in</h1>
        <p className="muted small">Orcafin SEO dashboard</p>
        <label htmlFor="password" className="small">Password</label>
        <input id="password" name="password" type="password" autoComplete="current-password" required autoFocus className="input" />
        {state?.error && <p className="login-error" role="alert">{state.error}</p>}
        <button type="submit" className="button" disabled={pending}>{pending ? "Signing in" : "Sign in"}</button>
      </form>
    </div>
  );
}
