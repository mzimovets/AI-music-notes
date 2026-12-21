import { Song } from "./types";
import { getCategories } from "./categories-store";
import { getBackendBaseUrl } from "./client-url";

export const getCategoryDisplay = (
  key: string,
  format: "short" | "full" = "short",
): string => {
  const category = getCategories().find((item) => item.key === key);

  if (!category) return key;

  if (format === "full") {
    const fullNames: Record<string, string> = {
      spiritual_chants: "Духовные канты",
      easter: "Пасхальные песни",
      carols: "Колядки",
      folk: "Народные песни",
      soviet: "Советские песни",
      military: "Военные песни",
      childrens: "Детские песни",
      other: "Другие песни",
    };
    return fullNames[key] || `${category.name} песни`;
  }

  return category.name;
};

export async function getData() {
  //   const data = await fetch("https://api.vercel.app/blog");
  const data = await fetch(`${getBackendBaseUrl()}/songs`);

  const posts = await data.json();
  return posts;
}

export const getSongs = async (category?: string) => {
  const backUrl = getBackendBaseUrl();

  if (category) {
    const data = await fetch(`${backUrl}/songs/${category}`);

    const posts = await data.json();
    return posts;
  } else {
    const data = await fetch(`${backUrl}/songs`);

    const posts = await data.json();
    return posts;
  }
};

export const getSongById = async (id: string) => {
  const data = await fetch(`${getBackendBaseUrl()}/song/${id}`);
  const posts = await data.json();
  return posts;
};

export const postSong = async (data: Song, id?: string) => {
  console.log("POst song data", data);
  const formData = new FormData();
  formData.append("name", data.name);
  formData.append("author", data.author || "");
  formData.append("file", data.file || "");
  formData.append("docType", data.docType || "");
  formData.append("category", data.category || "");
  formData.append("authorArrange", data.authorArrange || "");
  formData.append("authorLyrics", data.authorLyrics || "");
  if (data.reprises && data.reprises.length > 0) {
    formData.append("reprises", JSON.stringify(data.reprises));
  }
  const resp = await fetch(
    `${getBackendBaseUrl()}/song/${id}`,
    {
      method: "POST",
      body: formData,
    },
  );

  const posts = await resp.json();
  return posts;
};

export const putSong = async (data: Partial<Song>, id?: string) => {
  const formData = new FormData();
  if (data.name !== undefined) formData.append("name", data.name);
  formData.append("author", data.author || "");
  if (data.file) {
    formData.append("file", data.file);
  }
  formData.append("docType", data.docType || "");
  formData.append("category", data.category || "");
  formData.append("authorArrange", data.authorArrange || "");
  formData.append("authorLyrics", data.authorLyrics || "");
  if (data.reprises && data.reprises.length > 0) {
    formData.append("reprises", JSON.stringify(data.reprises));
  }
  const resp = await fetch(
    `${getBackendBaseUrl()}/song/${id}/true`,
    {
      method: "POST",
      body: formData,
    },
  );

  const posts = await resp.json();
  return posts;
};

export const deleteSong = async (id: string) => {
  console.log("delete song", id);
  const data = await fetch(
    `${getBackendBaseUrl()}/song/${id}/true`,
    {
      headers: {
        method: "GET",
      },
    },
  );

  const posts = await data.json();
  return posts;
};

export const deleteStack = async (id: string) => {
  console.log("delete stack", id);
  const data = await fetch(
    `${getBackendBaseUrl()}/stack/${id}/true`,
    {
      headers: {
        method: "GET",
      },
    },
  );

  const posts = await data.json();
  return posts;
};
