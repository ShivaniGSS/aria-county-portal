// Readable names for the generated contract types. Import from here, not from types.gen.ts.
import type {
  ConditionRatings, Contours, CrossSections, Manifest, PhotoStations, PointCloud, Profile, Road, RoadsideAssets, RoughnessAndRuts, PavementMarkings, Quality, Measure,
  Crashes, PavementDistresses, DrainageFindings, RoadGeometry, SightDistanceAndClearance, WiderTerrainUSGS3DEP, PavementForecast,
  LinearRef, Provenance, Validation,
} from './types.gen'

export type { Manifest, PointCloud, Quality, Measure, LinearRef, Provenance, Validation }
type Rec<T extends { records: unknown[] }> = T['records'][number]

export type RoadRecord = Rec<Road>
export type PhotoStation = Rec<PhotoStations>
export type Asset = Rec<RoadsideAssets>
export type ProfilePoint = Rec<Profile>
export type Rating = Rec<ConditionRatings>
export type RatingSystem = Rating['system']
export type ContourLine = Rec<Contours>
export type Roughness = Rec<RoughnessAndRuts>
export type Section = Rec<CrossSections>
export type Marking = Rec<PavementMarkings>
export type Crash = Rec<Crashes>
export type Distress = Rec<PavementDistresses>
export type SightRecordFull = Rec<SightDistanceAndClearance>
export type Forecast = PavementForecast
export type ForecastSegment = Rec<PavementForecast>

export interface DatasetMap {
  road: Road
  photo_stations: PhotoStations
  profile: Profile
  assets: RoadsideAssets
  ratings: ConditionRatings
  contours: Contours
  roughness: RoughnessAndRuts
  sections: CrossSections
  markings: PavementMarkings
  pointcloud: PointCloud
  crashes: Crashes
  distresses: PavementDistresses
  drainage: DrainageFindings
  geometry: RoadGeometry
  sight: SightDistanceAndClearance
  terrain: WiderTerrainUSGS3DEP
  forecast: PavementForecast
}
export type DatasetName = keyof DatasetMap
export type ManifestRoad = Manifest['roads'][number]
