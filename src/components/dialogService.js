const listeners = new Set();

export function subscribeAppDialog(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function openDialog(options) {
  return new Promise((resolve) => {
    const request = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      resolve,
      settled: false,
      ...options,
    };
    listeners.forEach((listener) => listener(request));
  });
}

export function appAlert(messageOrOptions) {
  const options = typeof messageOrOptions === "string"
    ? { message: messageOrOptions }
    : (messageOrOptions || {});
  return openDialog({
    type: options.type || "information",
    title: options.title || "Information",
    message: options.message || "",
    cancelText: null,
    confirmText: options.confirmText || "OK",
  });
}

export function appConfirm(options) {
  return openDialog({
    type: options?.type || "confirmation",
    title: options?.title || "Confirm",
    message: options?.message || "",
    cancelText: options?.cancelText || "Cancel",
    confirmText: options?.confirmText || "Confirm",
  });
}

export function appPrompt(options) {
  return openDialog({
    type: "prompt",
    title: options?.title || "Input",
    message: options?.message || "",
    defaultValue: options?.defaultValue ?? "",
    inputType: options?.inputType || "text",
    cancelText: options?.cancelText || "Cancel",
    confirmText: options?.confirmText || "OK",
  });
}
