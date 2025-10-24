"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChatKit, useChatKit } from "@openai/chatkit-react";
import {
  STARTER_PROMPTS,
  PLACEHOLDER_INPUT,
  GREETING,
  CREATE_SESSION_ENDPOINT,
  WORKFLOW_ID,
} from "@/lib/config";
import { ErrorOverlay } from "./ErrorOverlay";
import type { ColorScheme } from "@/hooks/useColorScheme";

export type FactAction = {
  type: "save";
  factId: string;
  factText: string;
};

type ChatKitPanelProps = {
  theme: ColorScheme;
  onWidgetAction: (action: FactAction) => Promise<void>;
  onResponseEnd: () => void;
  onThemeRequest: (scheme: ColorScheme) => void;
};

type ErrorState = {
  script: string | null;
  session: string | null;
  integration: string | null;
  retryable: boolean;
};

const isBrowser = typeof window !== "undefined";
const isDev = process.env.NODE_ENV !== "production";

const createInitialErrors = (): ErrorState => ({
  script: null,
  session: null,
  integration: null,
  retryable: false,
});

export function ChatKitPanel({
  theme,
  onWidgetAction,
  onResponseEnd,
  onThemeRequest,
}: ChatKitPanelProps) {
  const processedFacts = useRef(new Set<string>());
  const [errors, setErrors] = useState<ErrorState>(() => createInitialErrors());
  const [isInitializingSession, setIsInitializingSession] = useState(true);
  const isMountedRef = useRef(true);
  const [scriptStatus, setScriptStatus] = useState<
    "pending" | "ready" | "error"
  >(() =>
    isBrowser && window.customElements?.get("openai-chatkit")
      ? "ready"
      : "pending"
  );
  const [widgetInstanceKey, setWidgetInstanceKey] = useState(0);

  const setErrorState = useCallback((updates: Partial<ErrorState>) => {
    setErrors((current) => ({ ...current, ...updates }));
  }, []);

  useEffect(() => {
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!isBrowser) {
      return;
    }

    let timeoutId: number | undefined;

    const handleLoaded = () => {
      if (!isMountedRef.current) {
        return;
      }
      setScriptStatus("ready");
      setErrorState({ script: null });
    };

    const handleError = (event: Event) => {
      console.error("Failed to load chatkit.js for some reason", event);
      if (!isMountedRef.current) {
        return;
      }
      setScriptStatus("error");
      const detail = (event as CustomEvent<unknown>)?.detail ?? "unknown error";
      setErrorState({ script: `Error: ${detail}`, retryable: false });
      setIsInitializingSession(false);
    };

    window.addEventListener("chatkit-script-loaded", handleLoaded);
    window.addEventListener(
      "chatkit-script-error",
      handleError as EventListener
    );

    if (window.customElements?.get("openai-chatkit")) {
      handleLoaded();
    } else if (scriptStatus === "pending") {
      timeoutId = window.setTimeout(() => {
        if (!window.customElements?.get("openai-chatkit")) {
          handleError(
            new CustomEvent("chatkit-script-error", {
              detail:
                "ChatKit web component is unavailable. Verify that the script URL is reachable.",
            })
          );
        }
      }, 5000);
    }

    return () => {
      window.removeEventListener("chatkit-script-loaded", handleLoaded);
      window.removeEventListener(
        "chatkit-script-error",
        handleError as EventListener
      );
      if (timeoutId) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [scriptStatus, setErrorState]);

  const isWorkflowConfigured = Boolean(
    WORKFLOW_ID && !WORKFLOW_ID.startsWith("wf_replace")
  );

  useEffect(() => {
    if (!isWorkflowConfigured && isMountedRef.current) {
      setErrorState({
        session: "Set NEXT_PUBLIC_CHATKIT_WORKFLOW_ID in your .env.local file.",
        retryable: false,
      });
      setIsInitializingSession(false);
    }
  }, [isWorkflowConfigured, setErrorState]);

  const handleResetChat = useCallback(() => {
    processedFacts.current.clear();
    if (isBrowser) {
      setScriptStatus(
        window.customElements?.get("openai-chatkit") ? "ready" : "pending"
      );
    }
    setIsInitializingSession(true);
    setErrors(createInitialErrors());
    setWidgetInstanceKey((prev) => prev + 1);
  }, []);

  const getClientSecret = useCallback(
    async (currentSecret: string | null) => {
      if (isDev) {
        console.info("[ChatKitPanel] getClientSecret invoked", {
          currentSecretPresent: Boolean(currentSecret),
          workflowId: WORKFLOW_ID,
          endpoint: CREATE_SESSION_ENDPOINT,
        });
      }

      if (!isWorkflowConfigured) {
        const detail =
          "Set NEXT_PUBLIC_CHATKIT_WORKFLOW_ID in your .env.local file.";
        if (isMountedRef.current) {
          setErrorState({ session: detail, retryable: false });
          setIsInitializingSession(false);
        }
        throw new Error(detail);
      }

      if (isMountedRef.current) {
        if (!currentSecret) {
          setIsInitializingSession(true);
        }
        setErrorState({ session: null, integration: null, retryable: false });
      }

      try {
        const response = await fetch(CREATE_SESSION_ENDPOINT, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            workflow: { id: WORKFLOW_ID },
          }),
        });

        const raw = await response.text();

        if (isDev) {
          console.info("[ChatKitPanel] createSession response", {
            status: response.status,
            ok: response.ok,
            bodyPreview: raw.slice(0, 1600),
          });
        }

        let data: Record<string, unknown> = {};
        if (raw) {
          try {
            data = JSON.parse(raw) as Record<string, unknown>;
          } catch (parseError) {
            console.error(
              "Failed to parse create-session response",
              parseError
            );
          }
        }

        if (!response.ok) {
          const detail = extractErrorDetail(data, response.statusText);
          console.error("Create session request failed", {
            status: response.status,
            body: data,
          });
          throw new Error(detail);
        }

        const clientSecret = data?.client_secret as string | undefined;
        if (!clientSecret) {
          throw new Error("Missing client secret in response");
        }

        if (isMountedRef.current) {
          setErrorState({ session: null, integration: null });
        }

        return clientSecret;
      } catch (error) {
        console.error("Failed to create ChatKit session", error);
        const detail =
          error instanceof Error
            ? error.message
            : "Unable to start ChatKit session.";
        if (isMountedRef.current) {
          setErrorState({ session: detail, retryable: false });
        }
        throw error instanceof Error ? error : new Error(detail);
      } finally {
        if (isMountedRef.current && !currentSecret) {
          setIsInitializingSession(false);
        }
      }
    },
    [isWorkflowConfigured, setErrorState]
  );

  const chatkit = useChatKit({
    api: { getClientSecret },
    theme: {
      colorScheme: theme,
      color: {
        grayscale: {
          hue: 220,
          tint: 6,
          shade: theme === "dark" ? -1 : -4,
        },
        accent: {
          primary: theme === "dark" ? "#f1f5f9" : "#0f172a",
          level: 1,
        },
      },
      radius: "round",
    },
    startScreen: {
      greeting: GREETING,
      prompts: STARTER_PROMPTS,
    },
    composer: {
      placeholder: PLACEHOLDER_INPUT,
    },
    threadItemActions: {
      feedback: false,
    },
    onClientTool: async (invocation: {
      name: string;
      params: Record<string, unknown>;
    }) => {
      // if (invocation.name === "switch_theme") {
      //   const requested = invocation.params.theme;
      //   if (requested === "light" || requested === "dark") {
      //     if (isDev) {
      //       console.debug("[ChatKitPanel] switch_theme", requested);
      //     }
      //     onThemeRequest(requested);
      //     return { success: true };
      //   }
      //   return { success: false };
      // }
      //
      // if (invocation.name === "record_fact") {
      //   const id = String(invocation.params.fact_id ?? "");
      //   const text = String(invocation.params.fact_text ?? "");
      //   if (!id || processedFacts.current.has(id)) {
      //     return { success: true };
      //   }
      //   processedFacts.current.add(id);
      //   void onWidgetAction({
      //     type: "save",
      //     factId: id,
      //     factText: text.replace(/\s+/g, " ").trim(),
      //   });
      //   return { success: true };
      // }

      if (invocation.name === "get_host_app_config") {
        console.log("[ChatKitPanel] get_host_app_config", invocation.params);
        return {
          origin: "https://demo-supplier.enerex.com",
          accessToken: "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6Ik1UZzJRVGc0UWpGRlJEQkdSVGsyTkRVd09VRTVNamd6T0RZNU0wUXdOVVkyUVRFMk5ETXpSQSJ9.eyJlbWFpbCI6ImpvaGFuQHB1dHNib3guY29tIiwiaXNzIjoiaHR0cHM6Ly9lbmVyZ3lmcmFtZXdvcmtzLmF1dGgwLmNvbS8iLCJzdWIiOiJhdXRoMHw2NzMyNDM1NDg1NjQ5MmRhMTU3MTZjOTgiLCJhdWQiOlsiaHR0cHM6Ly9jb3JlbWFya2V0cGxhY2UuY29tIiwiaHR0cHM6Ly9lbmVyZ3lmcmFtZXdvcmtzLmF1dGgwLmNvbS91c2VyaW5mbyJdLCJpYXQiOjE3NjEyNDQxMTYsImV4cCI6MTc2MTMzMDUxNiwic2NvcGUiOiJvcGVuaWQgcHJvZmlsZSBlbWFpbCBhY2Nlc3M6Q00iLCJndHkiOiJwYXNzd29yZCIsImF6cCI6IlBSYU9sSEZVUm1zWnNPNVNpVkJZZ2Z6MW1qWTA1Y1RhIn0.LTdIjfqEw9RAZ6BrIM7_Nc0Zw_aUDUF9LmGoTgegwAY0_HzlR5G0YiUNX0LWfDpLywkXCBhnkTC-lwvDPS1XZp3xtNNmJ-zokdN2x6CSv14EutHY66XzKWV0OoIN9c5YZJ6uLSc7UhahI1i8mK9L_ZQkvhbWxfniDmRtbFavyMfzPtt2XMd7nREeBJRzXF0MHo7kkEfCZlsYt1Pjv-YIHpSahs0zEYXYwymZ0l_emes4jk9y5LP_ZCRsSDdWYbiIoMMBdQSJJwYOhdKJvbhdedUgZ4dl1m1WWVBLcoNeOS_F9uaDuz9z3qEHOPYmgRy7ZSs2N6MvTQdAoSqNdUdRRQ",
          idToken: "eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6Ik1UZzJRVGc0UWpGRlJEQkdSVGsyTkRVd09VRTVNamd6T0RZNU0wUXdOVVkyUVRFMk5ETXpSQSJ9.eyJodHRwOi8vY29yZW1hcmtldHBsYWNlLmNvbS9hcHBfbWV0YWRhdGEiOnsiYWxsb3dlZEFjY2VzcyI6WyJhY2Nlc3M6Q00iXSwiY29tcGFueU5hbWUiOiJFbmVyZXggRGVtbyIsImVuZXJleENvbXBhbnlJZCI6IjYzZWNkNWQ0LTc0NGUtNGU3Mi04NTk0LTg0Njk3MDMwMTFhOSIsInJvbGVzIjpbIkNvbXBhbnkgQWRtaW4iXSwidXNlclR5cGUiOiJicm9rZXIifSwiaHR0cHM6Ly9lbmVyZXguY29tL2FwcF9tZXRhZGF0YSI6eyJhbGxvd2VkQWNjZXNzIjpbImFjY2VzczpDTSJdLCJjb21wYW55TmFtZSI6IkVuZXJleCBEZW1vIiwiZW5lcmV4Q29tcGFueUlkIjoiNjNlY2Q1ZDQtNzQ0ZS00ZTcyLTg1OTQtODQ2OTcwMzAxMWE5Iiwicm9sZXMiOlsiQ29tcGFueSBBZG1pbiJdLCJ1c2VyVHlwZSI6ImJyb2tlciJ9LCJnaXZlbl9uYW1lIjoiSm9oYW4iLCJmYW1pbHlfbmFtZSI6IlNtaXRoIiwibmlja25hbWUiOiJqb2hhbiIsIm5hbWUiOiJKb2hhbiBTbWl0aCIsInBpY3R1cmUiOiJodHRwczovL3MuZ3JhdmF0YXIuY29tL2F2YXRhci8wZDIxYTEyYmYzZWM1MmY2NzJjYzFlMGQ1ZGJmOGI2MD9zPTQ4MCZyPXBnJmQ9aHR0cHMlM0ElMkYlMkZjZG4uYXV0aDAuY29tJTJGYXZhdGFycyUyRmpzLnBuZyIsInVwZGF0ZWRfYXQiOiIyMDI1LTEwLTIzVDE4OjI4OjM2LjEzN1oiLCJlbWFpbCI6ImpvaGFuQHB1dHNib3guY29tIiwiZW1haWxfdmVyaWZpZWQiOnRydWUsImlzcyI6Imh0dHBzOi8vZW5lcmd5ZnJhbWV3b3Jrcy5hdXRoMC5jb20vIiwiYXVkIjoiUFJhT2xIRlVSbXNac081U2lWQllnZnoxbWpZMDVjVGEiLCJzdWIiOiJhdXRoMHw2NzMyNDM1NDg1NjQ5MmRhMTU3MTZjOTgiLCJpYXQiOjE3NjEyNDQxMTYsImV4cCI6MTc2MTI4MDExNn0.b0tuvmiBP4NbHdWJGG78SKCyF8I7ynWi9-1cczM1qNI0MgkdZLVCYi8Jm0kcv41o6MCIzJfYpgwXXAHA6lebXu_rBJE8XBjv4nfZBIt1rkrSdDhtPO8LyVFZZ6Uxizi3kXpdZZVihsoyA4QvOxY3xUVyLceoF18u0brYR_p5YeBrt9O1kpWkzUTLA46op9hHCUptt5x2AitNU-6tDuQxFgemvxqzSSFtaRbQ9l8WjV1L5toJrkOFs0_BzfzAMlk4vYveWWXWvoHkguyzs2eRgyIa5r8DU72FFRGcDX8kJWAdLL127RKy0qkQDRGEL34WVHStFy_EyXR7AZhwiCMbKQ",
          appName: "ExchangeLive",
          currentDate: new Date().toISOString()
        };
      }
      return { success: false };

    },
    onResponseEnd: () => {
      onResponseEnd();
    },
    onResponseStart: () => {
      setErrorState({ integration: null, retryable: false });
    },
    onThreadChange: () => {
      processedFacts.current.clear();
    },
    onError: ({ error }: { error: unknown }) => {
      // Note that Chatkit UI handles errors for your users.
      // Thus, your app code doesn't need to display errors on UI.
      console.error("ChatKit error", error);
    },
  });

  const activeError = errors.session ?? errors.integration;
  const blockingError = errors.script ?? activeError;

  if (isDev) {
    console.debug("[ChatKitPanel] render state", {
      isInitializingSession,
      hasControl: Boolean(chatkit.control),
      scriptStatus,
      hasError: Boolean(blockingError),
      workflowId: WORKFLOW_ID,
    });
  }

  return (
    <div className="relative flex h-[90vh] w-full flex-col overflow-hidden bg-white shadow-sm transition-colors dark:bg-slate-900">
      <ChatKit
        key={widgetInstanceKey}
        control={chatkit.control}
        className={
          blockingError || isInitializingSession
            ? "pointer-events-none opacity-0"
            : "block h-full w-full"
        }
      />
      <ErrorOverlay
        error={blockingError}
        fallbackMessage={
          blockingError || !isInitializingSession
            ? null
            : "Loading assistant session..."
        }
        onRetry={blockingError && errors.retryable ? handleResetChat : null}
        retryLabel="Restart chat"
      />
    </div>
  );
}

function extractErrorDetail(
  payload: Record<string, unknown> | undefined,
  fallback: string
): string {
  if (!payload) {
    return fallback;
  }

  const error = payload.error;
  if (typeof error === "string") {
    return error;
  }

  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }

  const details = payload.details;
  if (typeof details === "string") {
    return details;
  }

  if (details && typeof details === "object" && "error" in details) {
    const nestedError = (details as { error?: unknown }).error;
    if (typeof nestedError === "string") {
      return nestedError;
    }
    if (
      nestedError &&
      typeof nestedError === "object" &&
      "message" in nestedError &&
      typeof (nestedError as { message?: unknown }).message === "string"
    ) {
      return (nestedError as { message: string }).message;
    }
  }

  if (typeof payload.message === "string") {
    return payload.message;
  }

  return fallback;
}
