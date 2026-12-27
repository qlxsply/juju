import "air-datepicker/air-datepicker.css";
import { mount } from "./mount";
import { WindowSession } from "./app/App";
import { TimeContextProvider } from "./components/date-time/time-context-provider";
import { SettingsPage } from "./components/shell/SettingsPage";

mount(<WindowSession>{({ appSettings, setAppSettings, requestClose }) =>
    <TimeContextProvider>
        <SettingsPage settings={appSettings} onSettingsChanged={setAppSettings} onBack={requestClose} />
    </TimeContextProvider>}
</WindowSession>);
