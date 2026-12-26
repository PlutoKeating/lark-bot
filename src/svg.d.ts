/** The bundler puts the text of the file here. */
declare module '*.svg' {
  const text: string;
  export default text;
}
