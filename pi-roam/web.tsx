// The page: a status button below the message box.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { BoxeryPart } from "./boxery-item.tsx";
import { messages } from "./messages.ts";
import { boxeryPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "below", part: boxeryPlugin.id("item"), component: BoxeryPart });
	self.contribute(Translations, messages.translations);
});
