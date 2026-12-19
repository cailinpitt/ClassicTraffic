const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const { addLocations, get511Locations } = require('../cameraLocations.js');

const durationOptions = [60, 90, 120, 180, 240, 480, 960];
const CAMERAS_PER_PAGE = 25;

class MassachusettsBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'massachusetts',
      videoOnly: true,
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  getDurationOptions() {
    return durationOptions;
  }

  getCaptureFlags() { return ['-rw_timeout', '15000000', '-headers', 'Referer: https://mass511.com/\\r\\nOrigin: https://mass511.com\\r\\n']; }

  async fetchCameras(options = {}) {
    console.log('Fetching cameras from Mass511...');

    try {
      const query = `query ($input: ListArgs!) {
        listCameraViewsQuery(input: $input) {
          cameraViews {
            category
            title
            uri
            url
            sources { type src }
            parentCollection {
              title
              uri
              location { routeDesignator }
            }
          }
          totalRecords
          error { message type }
        }
      }`;

      const headers = {
        'Content-Type': 'application/json',
        'Accept': '*/*',
        'Language': 'en',
        'Origin': 'https://mass511.com',
        'Referer': 'https://mass511.com/list/cameras',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
      };

      let response;
      if (this.wantAllCameras) {
        const views = [];
        let total = Infinity;
        for (let offset = 0; offset < total; offset += 100) {
          const { data } = await Axios.post('https://mass511.com/api/graphql', {
            query,
            variables: {
              input: {
                west: -180, south: -85, east: 180, north: 85,
                sortDirection: 'DESC', sortType: 'ROADWAY',
                freeSearchTerm: '', classificationsOrSlugs: [],
                recordLimit: 100, recordOffset: offset,
              },
            },
          }, { headers });
          const page = data.data.listCameraViewsQuery;
          total = page.totalRecords;
          views.push(...page.cameraViews);
          if (page.cameraViews.length === 0) break;
        }
        response = { data: { data: { listCameraViewsQuery: { cameraViews: views } } } };
      } else if (options.limit) {
        response = await Axios.post('https://mass511.com/api/graphql', {
          query,
          variables: {
            input: {
              west: -180, south: -85, east: 180, north: 85,
              sortDirection: 'DESC',
              sortType: 'ROADWAY',
              freeSearchTerm: options.search || '',
              classificationsOrSlugs: [],
              recordLimit: options.limit,
              recordOffset: 0,
            },
          },
        }, { headers });
      } else {
        // Fetch one record to get the total count
        const countResponse = await Axios.post('https://mass511.com/api/graphql', {
          query,
          variables: {
            input: {
              west: -180, south: -85, east: 180, north: 85,
              sortDirection: 'DESC',
              sortType: 'ROADWAY',
              freeSearchTerm: '',
              classificationsOrSlugs: [],
              recordLimit: 1,
              recordOffset: 0,
            },
          },
        }, { headers });

        const totalCameras = countResponse.data.data.listCameraViewsQuery.totalRecords;
        console.log(`Total cameras: ${totalCameras}`);
        const maxPage = Math.ceil(totalCameras / CAMERAS_PER_PAGE);
        const randomOffset = Math.floor(Math.random() * maxPage) * CAMERAS_PER_PAGE;
        console.log(`Fetching page at offset ${randomOffset}...`);
        response = await Axios.post('https://mass511.com/api/graphql', {
          query,
          variables: {
            input: {
              west: -180, south: -85, east: 180, north: 85,
              sortDirection: 'DESC',
              sortType: 'ROADWAY',
              freeSearchTerm: '',
              classificationsOrSlugs: [],
              recordLimit: CAMERAS_PER_PAGE,
              recordOffset: randomOffset,
            },
          },
        }, { headers });
      }

      const data = response.data.data.listCameraViewsQuery;
      if (data.error) {
        throw new Error(`API error: ${data.error.message}`);
      }

      const cameras = (data.cameraViews || [])
        .filter(cam => {
          const hlsSource = cam.sources && cam.sources.find(s => s.type === 'application/x-mpegURL');
          return hlsSource && hlsSource.src;
        })
        .map(cam => {
          const hlsSource = cam.sources.find(s => s.type === 'application/x-mpegURL');
          return {
            id: cam.uri,
            name: cam.title || cam.parentCollection?.title || 'Unknown',
            url: hlsSource.src,
            latitude: 0,
            longitude: 0,
          };
        });

      console.log(`${cameras.length} cameras with HLS streams on this page`);
      await addLocations(cameras, () => get511Locations('https://mass511.com'), c => c.id.split('/')[1]);
      return cameras;
    } catch (error) {
      console.error('Error fetching Massachusetts cameras:', error.message);
      return [];
    }
  }

  async fetchAllCameras(highway) {
    return this.fetchCameras({ search: highway, limit: 500 });
  }
}

const bot = new MassachusettsBot();
if (require.main === module) bot.start();
module.exports = MassachusettsBot;
