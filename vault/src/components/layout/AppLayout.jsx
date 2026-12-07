import { Outlet, Link, NavLink } from "react-router-dom";
import Logo from "../ui/Logo.jsx";
import Button from "../ui/Button.jsx";
import FeedbackWidget from "./FeedbackWidget.jsx";
import { useAuth } from "../../lib/AuthContext.jsx";

const APP_LINKS = [
  { to: "/dashboard", label: "Dashboard" },
  { to: "/vault", label: "Vault" },
  { to: "/claims", label: "Reviews" },
  // Remodel is hidden from customer-facing nav for launch (business
  // decision) — the route, code, and all saved data are untouched, so
  // this is reversible by just restoring this one line.
  { to: "/pricing-reference", label: "Pricing Reference" },
];

export default function AppLayout() {
  const { profile, user, isAdmin, signOut } = useAuth();
  const isSubscribed = profile && ["trialing", "active"].includes(profile.subscription_status);
  // Dashboard/Vault/Claims are paywalled — no point showing them in the nav
  // (and inviting a redirect-to-/subscribe click) before there's an active
  // subscription to reach them with. Admin isn't gated on a subscription at
  // all (see RequireAdmin), so it shows regardless.
  const links = [
    ...(isSubscribed ? APP_LINKS : []),
    { to: "/account", label: "Account" },
    ...(isAdmin ? [{ to: "/admin", label: "Admin" }] : []),
  ];

  // Not a route — a static PDF served from /public (see vault/public/guide).
  // Shown regardless of subscription status, same reasoning as "Account":
  // someone deciding whether to subscribe can still want the walkthrough.

  return (
    <div className="flex min-h-screen flex-col bg-navy-950">
      <header className="sticky top-0 z-40 border-b border-navy-700/60 bg-navy-950/90 backdrop-blur">
        <div className="container-vault flex h-16 items-center justify-between">
          <Link to={isSubscribed ? "/dashboard" : "/account"}>
            <Logo />
          </Link>
          <div className="flex items-center gap-3">
            <span className="hidden text-sm text-white/60 sm:inline">
              {profile?.full_name || user?.email}
            </span>
            <Button variant="ghost" onClick={signOut} className="px-4 py-2.5 text-sm">
              Log out
            </Button>
          </div>
        </div>
        <nav className="container-vault flex items-center gap-1 overflow-x-auto pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {/* Moved out of the header row and into this scrollable row —
              same fix as the Feedback button's: at 320px, Logo + "Start
              free trial" + "Log out" together overflowed the header for
              every signed-in-but-unsubscribed visitor (i.e. anyone on
              /subscribe or /cart, exactly where this button matters most). */}
          {!isSubscribed && (
            <Button to="/subscribe" className="mr-1 shrink-0 px-4 py-2 text-sm">
              Start free trial
            </Button>
          )}
          {links.map((l) => (
            <NavLink
              key={l.to}
              to={l.to}
              className={({ isActive }) =>
                `shrink-0 rounded-lg px-4 py-2 text-sm font-bold transition ${
                  isActive ? "bg-gold-500 text-navy-950" : "text-white/70 hover:bg-navy-800 hover:text-white"
                }`
              }
            >
              {l.label}
            </NavLink>
          ))}
          <a
            href="/guide/Beeyond-Vault-How-To-Guide.pdf"
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 rounded-lg px-4 py-2 text-sm font-bold text-white/70 transition hover:bg-navy-800 hover:text-white"
          >
            Guide
          </a>
          {/* Same scrollable row as the nav links above, not a `fixed`
              floating button — see FeedbackWidget's own comment for why. */}
          <FeedbackWidget />
        </nav>
      </header>
      <main className="flex-1">
        <Outlet />
      </main>
    </div>
  );
}
