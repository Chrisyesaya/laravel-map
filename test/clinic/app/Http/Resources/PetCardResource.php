<?php
namespace App\Http\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

class PetCardResource extends JsonResource
{
    public function toArray($request): array
    {
        return [
            'id' => $this->id,
            'name' => $this->name,
            'species' => $this->species->name,
            'owner' => $this->whenLoaded('owner', fn () => ['name' => $this->owner->name, 'city' => $this->owner->branch->city]),
        ];
    }
}
