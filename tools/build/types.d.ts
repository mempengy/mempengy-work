declare module '@babel/core' {
  export interface TransformOptions {
    filename?: string;
    babelrc?: boolean;
    configFile?: boolean;
    sourceMaps?: boolean;
    parserOpts?: { plugins?: string[] };
    plugins?: unknown[];
  }

  export interface TransformResult {
    code?: string | null;
    map?: {
      version: number;
      sources: string[];
      names: string[];
      mappings: string;
      file?: string;
      sourcesContent?: (string | null)[];
    } | null;
  }

  export function transformAsync(code: string, options?: TransformOptions): Promise<TransformResult | null>;
}

declare module '@preact/signals-react-transform' {
  const plugin: unknown;

  export default plugin;
}
