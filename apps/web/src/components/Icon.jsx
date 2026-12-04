import { ChatCircleIcon, MagicWandIcon, ShareNetworkIcon, FilePptIcon, PresentationIcon, UsersIcon, LinkIcon, UploadSimpleIcon, LightningIcon, PencilSimpleIcon, EyeIcon, SparkleIcon, PaletteIcon, TimerIcon, ClockCounterClockwiseIcon, ListIcon, SunIcon, MoonIcon, SquaresFourIcon, GearSixIcon, CaretUpIcon, CaretDownIcon, CheckCircleIcon, WarningCircleIcon, ArrowUpIcon, PaperclipIcon, UserIcon, SignOutIcon, BookOpenTextIcon, CrosshairIcon } from '@phosphor-icons/react';

const ICONS = {
  chat: ChatCircleIcon, magic: MagicWandIcon, share: ShareNetworkIcon,
  pptx: FilePptIcon, presentation: PresentationIcon, people: UsersIcon,
  link: LinkIcon, upload: UploadSimpleIcon, bolt: LightningIcon,
  edit: PencilSimpleIcon, eye: EyeIcon, sparkles: SparkleIcon,
  palette: PaletteIcon, timer: TimerIcon, history: ClockCounterClockwiseIcon, menu: ListIcon,
  sun: SunIcon, moon: MoonIcon, templates: SquaresFourIcon,
  settings: GearSixIcon, 'caret-up': CaretUpIcon, user: UserIcon, logout: SignOutIcon,
  docs: BookOpenTextIcon,
  markup: CrosshairIcon,
  'caret-down': CaretDownIcon, check: CheckCircleIcon, warning: WarningCircleIcon, send: ArrowUpIcon, attach: PaperclipIcon,
};

export function Icon({ name, size = 18, className = '' }) {
  const Component = ICONS[name];
  if (!Component) return null;
  return <Component size={size} weight="duotone" className={`app-icon${className ? ` ${className}` : ''}`} aria-hidden="true" focusable="false" />;
}
