import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { Button } from "@heroui/react";
import { PageSpinner } from "./ListState";
import { Navbar } from "@agile-avocation/ui-pro";
import {
  JobWorkspace,
  readKind,
  type BoardProps,
  type JobKind,
  type ViewCounts,
} from "./JobWorkspace";
import { ActionMenu } from "./ListControls";
import brand from "../../config/brand.json";
import { ErrorBoundary } from "./manage/ErrorBoundary";
const Management = lazy(() =>
  import("./manage/main").then((m) => ({ default: m.Management })),
);
import { store, useManagement } from "./manage/store";
import { CLIENT_PROTOCOL_HEADERS } from "./client-protocol";
import { appliedKinds, profileKinds } from "./manage/profile-choice";

// Old extension links enter the same website and retain their requested view.
if (
  location.pathname === "/manage" ||
  location.pathname.startsWith("/manage/")
) {
  const previous = location.hash.slice(1);
  history.replaceState(
    null,
    "",
    "/" +
      location.search +
      "#" +
      (previous && previous !== "/" ? previous : "/applications"),
  );
}

export function SiteApp({ Board }: { Board: ComponentType<BoardProps> }) {
  const { pending, draftDirty, profiles, loading, docs } = useManagement();
  // The kinds shown are the tags of the person's Profiles; with none tagged
  // the full-time board shows. The last choice is kept per browser.
  const [chosenKind, setChosenKind] = useState<JobKind>(readKind);
  const kinds = profileKinds(profiles);
  const kind =
    loading || kinds.includes(chosenKind) ? chosenKind : kinds[0] || "newgrad";
  const setKind = useCallback((value: JobKind) => {
    setChosenKind(value);
    try {
      localStorage.setItem("radar-kind", value);
    } catch {}
  }, []);
  // Kept here so the navigation shows the last counts on the Profile pages.
  const [counts, setCounts] = useState<ViewCounts>({});
  const appliedKind = appliedKinds(
    kinds,
    docs.appliedList?.value || [],
    chosenKind,
  ).kind;
  const [route, setRoute] = useState(
    location.hash.slice(1).split("?")[0] ||
      (location.pathname === "/trash" ? "/trash" : "/"),
  );
  const activeRoute = useRef(route);
  activeRoute.current = route;
  const [session, setSession] = useState<{
    authenticated: boolean;
    request_id?: string;
  }>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const connect = useCallback(async () => {
    try {
      const response = await fetch("/api/session", {
        credentials: "same-origin",
        headers: CLIENT_PROTOCOL_HEADERS,
      });
      if (!response.ok) throw Error("暂时无法连接，请重试");
      setSession(await response.json());
      setError("");
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    const update = () => {
      const next = location.hash.slice(1).split("?")[0] || "/";
      if (store.state.draftDirty && next !== activeRoute.current) {
        history.replaceState(null, "", "#" + activeRoute.current);
        store.report(Error("请先保存或撤销资料更改"));
        return;
      }
      setRoute(next);
    };
    window.addEventListener("hashchange", update);
    void connect();
    return () => window.removeEventListener("hashchange", update);
  }, [connect]);
  useEffect(() => {
    if (session?.authenticated === false) {
      const timer = setInterval(connect, 5000);
      return () => clearInterval(timer);
    }
  }, [session?.authenticated, connect]);
  useEffect(() => {
    if (!session?.authenticated) return;
    void store.start(
      { authenticated: true },
      ["/applied", "/applications"].includes(activeRoute.current),
    );
    const before = (e: BeforeUnloadEvent) => {
      if (store.state.pending || store.state.unsaved) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => {
      store.stop();
      window.removeEventListener("beforeunload", before);
    };
  }, [session?.authenticated]);
  useEffect(() => {
    store.setApplicationsVisible(["/applied", "/applications"].includes(route));
  }, [route]);
  const links: [string, string, string[], number | undefined][] = [
    ["/", "岗位", ["/", "/trash"], counts[kind + "jobs"]],
    [
      "/applied",
      "已投递",
      ["/applied", "/applications"],
      counts[appliedKind + "applied"],
    ],
    ["/profile", "资料", [], undefined],
  ];
  return (
    <div className="site-shell">
      <Navbar aria-label="jobs 主导航" className="site-navbar" position="static" height="4rem">
        <Navbar.Header className="site-navbar-header">
          <Navbar.Brand>
            <a href="#/" className="site-brand">
              {brand.name}
            </a>
          </Navbar.Brand>
          <Navbar.Content className="site-nav">
            {links.map(([path, label, routes, count]) => {
              const selected = routes.length
                ? routes.includes(route)
                : route.startsWith(path);
              return (
                <Navbar.Item<"button">
                  key={path}
                  aria-label={label}
                  isCurrent={selected}
                  disabled={pending > 0 || draftDirty}
                  onClick={() => {
                    location.hash = path;
                  }}
                >
                  {label}
                  {count !== undefined && (
                    <span className="view-count">{count.toLocaleString()}</span>
                  )}
                </Navbar.Item>
              );
            })}
          </Navbar.Content>
          <Navbar.Spacer />
          {session?.authenticated && (
            <ActionMenu
              label="设置与账号"
              items={[
                {
                  id: "settings",
                  label: "设置",
                  disabled: pending > 0 || draftDirty,
                  onAction: () => {
                    location.hash = "/settings";
                  },
                },
                {
                  id: "logout",
                  label: "退出登录",
                  onAction: async () => {
                    await fetch("/api/session", {
                      method: "DELETE",
                      credentials: "same-origin",
                    });
                    location.reload();
                  },
                },
              ]}
            />
          )}
        </Navbar.Header>
      </Navbar>
      <main className="site-main">
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        {!session ? (
          <PageSpinner label="正在连接 jobs" />
        ) : !session.authenticated ? (
          <section className="mx-auto my-16 flex max-w-md flex-col gap-5">
            <h1>连接你的 jobs</h1>
            <p className="text-muted">
              把连接码发给有服务器访问权限的助手，批准这次浏览器登录。
              岗位、投递记录和个人资料共用这次登录。
            </p>
            <code>{session.request_id || "正在连接…"}</code>
            <div className="flex gap-2">
              <Button
                variant="secondary"
                onPress={async () => {
                  try {
                    await navigator.clipboard.writeText(
                      session.request_id || "",
                    );
                    setCopied(true);
                  } catch {
                    setError("请选中连接码复制");
                  }
                }}
              >
                {copied ? "已复制" : "复制连接码"}
              </Button>
              <Button onPress={connect}>已批准，进入</Button>
            </div>
          </section>
        ) : (
          <ErrorBoundary>
            {["/", "/applied", "/applications", "/trash"].includes(route) ? (
              <JobWorkspace
                Board={Board}
                kind={kind}
                kinds={kinds}
                chosenKind={chosenKind}
                setKind={setKind}
                route={route}
                counts={counts}
                setCounts={setCounts}
              />
            ) : (
              <Suspense fallback={<PageSpinner label="正在读取资料" />}>
                <Management route={route} />
              </Suspense>
            )}
          </ErrorBoundary>
        )}
      </main>
    </div>
  );
}
