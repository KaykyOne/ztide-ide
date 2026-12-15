import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectDialog, urlOwner } from "./ProjectDialog";
import * as ipc from "../ipc";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => "/picked"),
}));

vi.mock("../ipc", async (orig) => ({
  ...(await orig<typeof import("../ipc")>()),
  gitAccountsList: vi.fn(async () => [
    { id: "a1", label: "Pessoal", username: "eu", host: "github.com", sshKey: "/h/.ssh/id_pessoal", gitName: "", gitEmail: "", cloneDir: "/home/eu/pessoais" },
    { id: "a2", label: "Trabalho", username: "empresa", host: "github.com", sshKey: "/h/.ssh/id_trab", gitName: "", gitEmail: "", cloneDir: "/home/eu/trabalho" },
  ]),
  gitClone: vi.fn(async () => ({ path: "/home/eu/trabalho/clientes/api", name: "api" })),
}));

describe("urlOwner", () => {
  it("reads the owner from https, scp and short forms", () => {
    expect(urlOwner("https://github.com/empresa/api.git")).toBe("empresa");
    expect(urlOwner("git@github.com:eu/x.git")).toBe("eu");
    expect(urlOwner("eu/x")).toBe("eu");
    expect(urlOwner("https://github.com/empresa")).toBeNull();
  });
});

describe("ProjectDialog clone with a git account", () => {
  beforeEach(() => localStorage.clear());

  it("picks the account from the URL owner and clones into its folder", async () => {
    render(<ProjectDialog initialCloneUrl="" onSave={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /clone from git/i }));
    await waitFor(() => expect(screen.getByRole("option", { name: /Trabalho/ })).toBeTruthy());

    fireEvent.change(screen.getByPlaceholderText("https://github.com/user/repo.git"), {
      target: { value: "https://github.com/empresa/api" },
    });
    expect((screen.getByLabelText("Conta Git") as HTMLSelectElement).value).toBe("a2");
    expect(screen.getByText("/home/eu/trabalho")).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/clientes\/acme/), { target: { value: "clientes" } });
    fireEvent.click(screen.getByRole("button", { name: "Clone" }));

    await waitFor(() =>
      expect(ipc.gitClone).toHaveBeenCalledWith("/home/eu/trabalho", "https://github.com/empresa/api", "a2", "clientes"),
    );
    await waitFor(() => expect(screen.getByText("/home/eu/trabalho/clientes/api")).toBeTruthy());
    expect(localStorage.getItem("ztide.clone.account")).toBe("a2");
  });
});
