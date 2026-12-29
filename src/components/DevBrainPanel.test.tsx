// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const api = vi.hoisted(() => ({
  devbrainStatus: vi.fn(),
  devbrainConnect: vi.fn(),
  detectSlug: vi.fn(),
  listProjects: vi.fn(),
  listTasks: vi.fn(),
  listSkills: vi.fn(),
  readSkill: vi.fn(),
  getTask: vi.fn(),
  createTask: vi.fn(),
  codexModels: vi.fn(),
}));
vi.mock("../devbrain", async (original) => ({ ...(await original<object>()), ...api }));
vi.mock("../ipc", async (original) => ({ ...(await original<object>()), gitRepos: vi.fn(), gitBranches: vi.fn() }));
import * as ipc from "../ipc";
import { DevBrainPanel } from "./DevBrainPanel";

const connected = { connected: true, url: "https://brain.example.com", insecure: false };
const task = {
  id: "1", project: "loja", title: "Arrumar frete", prompt: "Detalhes", agent: "claude", branchMode: "new",
  branch: null, baseBranch: null, status: "queued", runner: null, resultBranch: null, summary: null, error: null,
  cancelRequested: false, attachments: [], planModel: null, execModel: null, planFirst: false,
};
const onStart = vi.fn();
const show = () =>
  render(
    <DevBrainPanel projectId="p" components={[{ label: "api", path: "/r" }]} visible onStart={onStart}
      onShowRun={vi.fn()} onNotice={vi.fn()} />,
  );

beforeEach(() => {
  localStorage.clear();
  onStart.mockReset().mockResolvedValue(undefined);
  api.devbrainStatus.mockResolvedValue(connected);
  api.detectSlug.mockResolvedValue("loja");
  api.listProjects.mockResolvedValue([{ slug: "loja", name: "Loja", active: true }]);
  api.listTasks.mockResolvedValue([task]);
  api.getTask.mockResolvedValue(task);
  api.codexModels.mockResolvedValue([]);
  vi.mocked(ipc.gitBranches).mockResolvedValue([]);
  vi.mocked(ipc.gitRepos).mockResolvedValue([{ path: "/r", name: "r", components: [], branch: "main", detached: false }]);
});
afterEach(cleanup);

it("asks for the address and key, shows a refusal, then opens the project", async () => {
  api.devbrainStatus.mockResolvedValue({ connected: false, url: null, insecure: false });
  api.devbrainConnect.mockRejectedValueOnce("A chave não é válida").mockResolvedValueOnce({ status: connected, warnings: [] });
  show();
  fireEvent.change(await screen.findByLabelText("Endereço"), { target: { value: "https://brain.example.com" } });
  fireEvent.change(screen.getByLabelText("Chave de acesso"), { target: { value: "dvb_k" } });
  fireEvent.click(screen.getByText("Conectar"));
  expect((await screen.findByRole("alert")).textContent).toBe("A chave não é válida");
  fireEvent.click(screen.getByText("Conectar"));
  expect(await screen.findByText("Arrumar frete")).toBeTruthy();
});

it("starts a queued task in the project's repository", async () => {
  show();
  const play = await screen.findByLabelText("Iniciar Arrumar frete");
  await waitFor(() => expect((play as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(play);
  await waitFor(() => expect(onStart).toHaveBeenCalledWith(task, "/r"));
});

it("opens a skill's text", async () => {
  api.listSkills.mockResolvedValue([{ slug: "s", name: "Revisar", description: "Como revisar", scope: "project" }]);
  api.readSkill.mockResolvedValue("Passo um");
  show();
  fireEvent.click(await screen.findByText("Skills"));
  fireEvent.click(await screen.findByText("Revisar"));
  expect(await screen.findByText("Passo um")).toBeTruthy();
  expect(api.readSkill).toHaveBeenCalledWith("loja", "s");
});

it("says what to do when the project names no DevBrain project", async () => {
  api.detectSlug.mockResolvedValue(null);
  show();
  expect(await screen.findByText(/Escolha acima/)).toBeTruthy();
  fireEvent.change(await screen.findByLabelText("Projeto no DevBrain"), { target: { value: "loja" } });
  expect(await screen.findByText("Arrumar frete")).toBeTruthy();
});

it("registers a task with a plan model, an execution model and a pasted image", async () => {
  api.createTask.mockRejectedValueOnce(new Error("Dados inválidos")).mockResolvedValueOnce(task);
  show();
  fireEvent.click(await screen.findByText("+ Nova tarefa"));
  fireEvent.change(await screen.findByLabelText("Título"), { target: { value: "Arrumar frete" } });
  const prompt = screen.getByLabelText("O que fazer");
  fireEvent.change(prompt, { target: { value: "Detalhes" } });
  const image = new File(["abc"], "image.png", { type: "image/png" });
  const clipboardData = { items: [{ kind: "file", type: "image/png", getAsFile: () => image }] };
  fireEvent.paste(prompt, { clipboardData });
  await screen.findByText("image.png");
  fireEvent.paste(prompt, { clipboardData });
  await screen.findByText("2-image.png");
  expect(screen.queryByLabelText("Modelo que planeja")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.change(screen.getByLabelText("Modelo que planeja"), { target: { value: "fable" } });
  fireEvent.change(screen.getByLabelText("Modelo que executa"), { target: { value: "sonnet" } });
  fireEvent.click(screen.getByText("Cadastrar"));
  expect((await screen.findByRole("alert")).textContent).toBe("Dados inválidos");
  fireEvent.click(screen.getByText("Cadastrar e iniciar"));
  await waitFor(() => expect(onStart).toHaveBeenCalledWith(task, "/r"));
  expect(api.createTask).toHaveBeenLastCalledWith(
    expect.objectContaining({
      project: "loja", title: "Arrumar frete", agent: "claude", branchMode: "new", branch: "", baseBranch: "",
      planFirst: true, planModel: "fable", execModel: "sonnet",
      attachments: [
        { name: "image.png", mimeType: "image/png", data: btoa("abc") },
        { name: "2-image.png", mimeType: "image/png", data: btoa("abc") },
      ],
    }),
  );
});

it("keeps the draft when closed, and accepts a model typed by hand", async () => {
  show();
  fireEvent.click(await screen.findByText("+ Nova tarefa"));
  fireEvent.change(await screen.findByLabelText("Título"), { target: { value: "Rascunho" } });
  fireEvent.change(screen.getByLabelText("Modelo que executa"), { target: { value: "\0" } });
  fireEvent.change(screen.getByLabelText("Modelo que executa: id"), { target: { value: "claude-x" } });
  expect((screen.getByText("Cadastrar").closest("button") as HTMLButtonElement).disabled).toBe(true);
  cleanup();
  show();
  fireEvent.click(await screen.findByText("+ Nova tarefa"));
  expect((await screen.findByLabelText<HTMLInputElement>("Título")).value).toBe("Rascunho");
});
