export type ModelCategory =
  | "locomotives"
  | "metro-cars"
  | "electric-and-diesel-trains"
  | "passenger-cars"
  | "special-cars"
  | "parts";

export interface Model {
  id: string;
  name: string;
  path?: string;
  category?: ModelCategory;
  subcategory?: string;
  preview?: string;
  texturePacks?: TexturePack[];
  available?: boolean;
  description?: string;
  year?: number;
  maxSpeed?: number;
  power?: number;
}

export interface TexturePack {
  id: string;
  name: string;
  path: string;
  /** Соответствие имени материала ASCII-имени файла в паке. */
  textureMap?: Record<string, string>;
}

export interface ModelPart {
  name: string;
  materialName: string;
  /** Имя исходной текстуры из glTF; ключ подбора файла текстур-пака. */
  textureSource?: string;
  mesh?: any;
  description?: string;
  metadata?: Record<string, any>;
  visible?: boolean;
}

export interface ConfiguratorState {
  selectedModel: Model | null;
  selectedPart: ModelPart | null;
  parts: ModelPart[];
  selectedTexturePack: TexturePack | null;
}
