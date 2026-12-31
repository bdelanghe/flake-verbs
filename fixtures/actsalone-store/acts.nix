{ config, lib, ... }:
let cfg = config.programs.tool-a; in
{
  options.programs.tool-a.enable = lib.mkEnableOption "tool-a";
  config = lib.mkMerge [
    { home.sessionVariables.TOOL_A = "1"; } # set with or without the option
    (lib.mkIf cfg.enable { })
  ];
}
