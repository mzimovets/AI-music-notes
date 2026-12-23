"use client";
import { SearchIcon } from "@/components/icons";
import { Monogram } from "@/components/monogram";
import { useParams } from "next/navigation";
import { Card, Input, CardBody, CardHeader } from "@heroui/react";
import { usePlaylistContext } from "../PlaylistContextProvider";
import { useCategories } from "@/hooks/useCategories";
import { ChangeEvent } from "react";
import { CategoryViewSwitch } from "./CategoryViewSwitch";
import { NavBackButton } from "./NavBackButton";

export const CategoryHeader = () => {
  const params = useParams<{ category: string }>();
  const { category } = params;

  const context = usePlaylistContext();
  const { songsResponse } = context;
  const songs = songsResponse?.docs;
  const { searchValue, setSearchValue } = context;

  const getSongWord = (count: number) => {
    if (count === 0) return "песен";

    const lastDigit = count % 10;
    const lastTwoDigits = count % 100;

    if (lastTwoDigits >= 11 && lastTwoDigits <= 14) {
      return "песен";
    }

    if (lastDigit === 1) {
      return "песня";
    } else if (lastDigit >= 2 && lastDigit <= 4) {
      return "песни";
    } else {
      return "песен";
    }
  };

  const handleSearchChange = (event: ChangeEvent<HTMLInputElement>) => {
    setSearchValue(event.target.value);
  };

  const { categories } = useCategories();
  const categoryObj = categories.find((ctg) => ctg.key == category);

  return (
    <div className="flex flex-col md:flex-row gap-8" >
      {/* Левая колонка: картинка, кнопка абсолютно левее */}
      <div className="md:w-auto md:grow-0 flex justify-center md:justify-start">
        <div className="relative">
          <NavBackButton />
          <div className="w-[200px] aspect-square rounded-xl overflow-hidden shadow-md">
            {categoryObj?.image && <img
              alt="album cover"
              className="object-cover w-full h-full"
              src={categoryObj.image}
              width={200}
              height={200}
            />}
          </div>
        </div>
      </div>

      {/* Правая колонка с контентом */}
      <div className="min-w-0 md:flex-1" style={{flexGrow: 1}}>
        <Card className="py-4 w-full h-full">
          <CardHeader className="py-0 gap-3 justify-between">
            <div className="min-w-0">
              <h1 className="font-header leading-tight break-words">{categoryObj?.name || category}</h1>
              <small className="text-default-500 font-pheader" style={{ fontSize: "16px" }}>
                {songs.length} {getSongWord(songs.length)}
              </small>
            </div>
            <CategoryViewSwitch {...context.view} />
          </CardHeader>
          <CardBody className="py-0 w-full flex-col">
            <Input
              type="search"
              placeholder="Поиск"
              value={searchValue}
              isClearable
              onClear={() => setSearchValue("")}
              onChange={handleSearchChange}
              startContent={<SearchIcon className="text-default-400 mr-2" />}
              className="mx-auto mt-4"
              classNames={{
                inputWrapper: "bg-[#FFFAF5] rounded-md",
                input: "text-sm input-header",
                clearButton: "text-[#BD9673] hover:text-[#7D5E42]",
              }}
            />
            <div className="max-h-16">
              <Monogram className="mt-4 mx-auto max-h-8" />
            </div>
          </CardBody>
        </Card>
      </div>
    </div>
  );
};
