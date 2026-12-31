import { ActionIcon } from "@mantine/core";
import { IconBrandGithub } from "@tabler/icons-react";
import { useI18n } from "../../../i18n";

export const SOURCE_URL = "https://github.com/jiaton/drivelyrics";
/** The integration guide (docs/feed.md), as the public mirror shows it. */
export const DEVELOPER_GUIDE_URL = `${SOURCE_URL}/blob/main/docs/feed.md`;
export const HA_REPO_URL = "https://github.com/jiaton/drivelyrics-homeassistant";
// my.home-assistant.io links open the user's own Home Assistant at the right page.
export const HA_HACS_URL = "https://my.home-assistant.io/redirect/hacs_repository/?owner=jiaton&repository=drivelyrics-homeassistant&category=integration";

/** The GitHub mark linking to the source, for the top-right of the public pages. */
export function GitHubLink() {
  const { t } = useI18n();
  return (
    <ActionIcon component="a" href={SOURCE_URL} target="_blank" rel="noreferrer" variant="subtle" color="gray" size="lg" aria-label={t.nav.source} title={t.nav.source}>
      <IconBrandGithub size={22} />
    </ActionIcon>
  );
}
