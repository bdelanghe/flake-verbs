{ config, lib, ... }:
let cfg = config.programs.tool-b; in
{
  # On unless somebody turns it off.
  options.programs.tool-b.enable = lib.mkEnableOption "tool-b" // { default = true; };
  config = lib.mkIf cfg.enable { };
}
