// The kit, loaded only with a kit screen (see lazyKit.tsx): nothing here is in the lyrics
// screen's chunk. Mantine's CSS comes per component (≈13 kB gzip instead of ≈31 kB for
// all of it); add a component's file here when a screen starts using it —
// KitRoot.test.ts fails when one is missing.
import "@fontsource-variable/inter/wght.css";
import "@mantine/core/styles/default-css-variables.css";
import "@mantine/core/styles/UnstyledButton.css";
import "@mantine/core/styles/VisuallyHidden.css";
import "@mantine/core/styles/Paper.css";
import "@mantine/core/styles/CloseButton.css";
import "@mantine/core/styles/Overlay.css";
import "@mantine/core/styles/ModalBase.css";
import "@mantine/core/styles/Modal.css";
import "@mantine/core/styles/Input.css";
import "@mantine/core/styles/InlineInput.css";
import "@mantine/core/styles/FloatingIndicator.css";
import "@mantine/core/styles/Group.css";
import "@mantine/core/styles/Stack.css";
import "@mantine/core/styles/Flex.css";
import "@mantine/core/styles/Text.css";
import "@mantine/core/styles/Anchor.css";
import "@mantine/core/styles/Divider.css";
import "@mantine/core/styles/Button.css";
import "@mantine/core/styles/Switch.css";
import "@mantine/core/styles/SegmentedControl.css";
import "@mantine/core/styles/Slider.css";
import "@mantine/core/styles/ScrollArea.css";
import "@mantine/core/styles/NavLink.css";
import "@mantine/core/styles/Badge.css";
import "@mantine/core/styles/ThemeIcon.css";
import "@mantine/core/styles/Loader.css";
import "@mantine/core/styles/Alert.css";
import "@mantine/core/styles/Container.css";
import "@mantine/core/styles/Title.css";
import "@mantine/core/styles/Code.css";
import "@mantine/core/styles/List.css";
import "@mantine/core/styles/Accordion.css";
import "@mantine/core/styles/PinInput.css";
import "@mantine/core/styles/Table.css";
import "@mantine/core/styles/SimpleGrid.css";
import "@mantine/core/styles/NumberInput.css";
import "@mantine/core/styles/ActionIcon.css";
import "@mantine/core/styles/PasswordInput.css";
import "@mantine/core/styles/Center.css";
import "../../theme/kit.css";
import type { ReactNode } from "react";
import { MantineProvider } from "@mantine/core";
import { cssVariablesResolver, theme } from "../../theme/theme";

/** Mantine around one kit screen. `page`: a full-screen page that scrolls itself; otherwise only dialogs (portals). */
export function KitRoot({ children, page = false }: { children: ReactNode; page?: boolean }) {
  return (
    <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} forceColorScheme="dark">
      <div className={page ? "kit kit-page" : "kit"}>{children}</div>
    </MantineProvider>
  );
}
