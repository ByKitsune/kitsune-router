import DashboardLayout from "@/shared/components/layouts/DashboardLayout";
import RuntimeI18nBoundary from "@/i18n/RuntimeI18nBoundary";

// Let the keyboard resize this workspace, without restricting browser zoom.
export const viewport = { interactiveWidget: "resizes-content" };

export default function DashboardRootLayout({ children }) {
  return <RuntimeI18nBoundary><DashboardLayout>{children}</DashboardLayout></RuntimeI18nBoundary>;
}

