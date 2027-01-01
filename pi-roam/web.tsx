// The page: a status button below the message box, and Boxery's settings.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { thingPage } from "@earendil-works/pi-roam/v1/web";
import { composerPart } from "@earendil-works/pi-roam/v1/web/transcript";
import { BoxeryPart } from "./boxery-item.tsx";
import { BoxeryMark } from "./boxery-mark.tsx";
import { messages } from "./messages.ts";
import { boxeryPlugin } from "./plugin.ts";
import { VmHostKind } from "./vm-host.ts";
import { VmHostMake, VmHostSettings } from "./vm-host-form.tsx";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "below", part: boxeryPlugin.id("item"), component: BoxeryPart });
	thingPage(self, VmHostKind, {
		title: messages.message("settingsTitle"),
		icon: BoxeryMark,
		views: [],
		configuration: true,
		make: { component: VmHostMake },
		settings: { component: VmHostSettings },
		hiddenLine: messages.message("settingsHidden"),
	});
	self.contribute(Translations, messages.translations);
});
