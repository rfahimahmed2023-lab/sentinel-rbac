import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { createApiClient } from "../src/api/client";
import { createQueryClient } from "../src/api/context";
import { App } from "../src/app";

/** The whole app at an address, as after a page load. */
export async function open(path = "/overview") {
  const api = createApiClient("http://api.test");
  const view = render(<MemoryRouter initialEntries={[path]}><App api={api} queryClient={createQueryClient()} /></MemoryRouter>);
  await act(() => api.restore());
  return { api, user: userEvent.setup(), ...view };
}
