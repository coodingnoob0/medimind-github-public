import { HttpError } from '../utils/httpError.js';

// validate({ body: schema, params: schema, query: schema })
export function validate(schemas) {
  return (req, _res, next) => {
    for (const part of ['params', 'query', 'body']) {
      if (!schemas[part]) continue;
      const { error, value } = schemas[part].validate(req[part], {
        abortEarly: false,
        stripUnknown: true,
      });
      if (error) {
        return next(new HttpError(400, 'Validation failed', error.details.map((d) => d.message)));
      }
      // Express 5 makes req.query a getter, so keep validated data separately.
      req.valid = { ...req.valid, [part]: value };
    }
    next();
  };
}
