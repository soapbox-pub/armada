import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { DirectMessageSettings } from "@/components/settings/DirectMessageSettings";
import { AppContext, defaultConfig } from "@/contexts/AppContext";

function Settings() {
  const [config, updateConfig] = useState(defaultConfig);
  return <AppContext.Provider value={{ config, updateConfig }}><DirectMessageSettings /></AppContext.Provider>;
}

describe("DM rail preferences", () => {
  it("keeps the conversation choice while the recent rail is off", () => {
    render(<Settings />);
    const toggle = screen.getByRole("switch", { name: "Recent DMs in the rail" });
    expect(screen.getByRole("combobox", { name: "Conversations to show" })).toHaveTextContent("Unread conversations");
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "All conversations" }));
    expect(screen.getByRole("combobox")).toHaveTextContent("All conversations");
    fireEvent.click(toggle);
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole("combobox")).toHaveTextContent("All conversations");
  });
});
