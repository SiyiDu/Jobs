import { lazy, Suspense } from "react";
import { Button, Card } from "@heroui/react";
import { PageSpinner } from "../ListState";
const Profile = lazy(() =>
  import("./Profile").then((m) => ({ default: m.Profile })),
);
const NewProfile = lazy(() =>
  import("./NewProfile").then((m) => ({ default: m.NewProfile })),
);
const ProfileList = lazy(() =>
  import("./ProfileList").then((m) => ({ default: m.ProfileList })),
);
const Settings = lazy(() =>
  import("./Settings").then((m) => ({ default: m.Settings })),
);
import { store, useManagement } from "./store";

export function Management({ route }: { route: string }) {
  const state = useManagement();
  const error = state.error || state.profileError || state.refreshError;
  return (
    <>
      {state.authenticated && (state.pending > 0 || state.unsaved > 0) && (
        <div className="pb-6 flex flex-wrap items-center gap-4 text-sm">
          <span role="status" className="text-muted">
            {state.pending ? "正在保存…" : ""}
          </span>
          {state.unsaved > 0 && (
            <Button
              variant="secondary"
              isDisabled={state.pending > 0}
              onPress={() => {
                void store.retryFailed().catch(store.report);
              }}
            >
              重试未保存更改
            </Button>
          )}
        </div>
      )}
      <Suspense fallback={<PageSpinner label="正在读取资料" />}>
        <section className="space-y-6" aria-label="投递管理">
          {error && (
            <Card>
              <Card.Content>
                <div
                  role="alert"
                  className="flex justify-between items-start gap-4 text-danger"
                >
                  <p>{error}</p>
                  <Button variant="ghost" onPress={store.clearError}>
                    关闭
                  </Button>
                </div>
              </Card.Content>
            </Card>
          )}
          {state.loading ? (
            <PageSpinner label="正在读取资料" />
          ) : !state.authenticated ? (
            <Card>
              <Card.Content>
                请先在{" "}
                <a href="/" className="text-accent">
                  jobs 岗位页
                </a>{" "}
                登录，再打开投递管理。
              </Card.Content>
            </Card>
          ) : route === "/profile/new" ? (
            <NewProfile />
          ) : route.startsWith("/profile/") ? (
            <Profile id={decodeURIComponent(route.split("/")[2])} />
          ) : route.startsWith("/settings") ? (
            <Settings route={route} />
          ) : (
            <ProfileList />
          )}
        </section>
      </Suspense>
    </>
  );
}
