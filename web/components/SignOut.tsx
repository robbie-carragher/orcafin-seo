"use client";

import { usePathname } from "next/navigation";
import { logout } from "@/app/login/actions";

export default function SignOut() {
  if (usePathname() === "/login") return null;
  return (
    <form action={logout} className="signout">
      <button type="submit" className="link-button">Sign out</button>
    </form>
  );
}
